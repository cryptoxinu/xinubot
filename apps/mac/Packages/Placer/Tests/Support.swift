import CryptoKit
import Foundation
import HelperCore
import HelperTestSupport
import Synchronization
import Testing
import XinuProtocol

@testable import Placer

/// A folder that is gone when the test ends.
final class Scratch: Sendable {
  let url: URL
  /// With `owners` it lies on the disk of macOS, wherever TMPDIR lies. Only a test that opens a real image needs it:
  /// macOS gives an account no mount point on a volume that ignores ownership, and outside disks do so by default.
  init(owners: Bool = false) throws {
    var folder = FileManager.default.temporaryDirectory
    if owners {
      var name = [CChar](repeating: 0, count: Int(PATH_MAX))
      try #require(confstr(_CS_DARWIN_USER_TEMP_DIR, &name, name.count) > 0)
      folder = URL(filePath: String(cString: name))
    }
    let made = folder.appending(path: "xinu-\(UUID().uuidString)")
    try FileManager.default.createDirectory(at: made, withIntermediateDirectories: true)
    url = made.resolvingSymlinksInPath()
  }
  deinit { try? FileManager.default.removeItem(at: url) }
}

/// An app that says its version twice: in its Info.plist and in a file, so that a half one is seen.
func makeApp(_ at: URL, _ version: String, build: Int) throws {
  let inside = at.appending(path: "Contents/MacOS")
  try FileManager.default.createDirectory(at: inside, withIntermediateDirectories: true)
  let info: [String: Any] = [
    "CFBundleIdentifier": "org.example.host", "CFBundleShortVersionString": version,
    "CFBundleVersion": String(build), "LSMinimumSystemVersion": "27.0",
    "CFBundleExecutable": "Xinu Host",
  ]
  try PropertyListSerialization.data(fromPropertyList: info, format: .xml, options: 0)
    .write(to: at.appending(path: "Contents/Info.plist"))
  try Data(version.utf8).write(to: inside.appending(path: "Xinu Host"))
}
func program(_ app: URL) -> String? {
  try? String(contentsOf: app.appending(path: "Contents/MacOS/Xinu Host"), encoding: .utf8)
}

/// The tools of macOS, but the image is opened by copying the app that the test says is in it.
final class ImageCommands: CommandRunner {
  let real = SystemCommands(patience: 60)
  let inside: URL
  let fails = Mutex<Set<String>>([])
  init(inside: URL) { self.inside = inside }
  func run(_ path: String, _ arguments: [String]) async -> CommandResult? {
    if fails.withLock({ $0.contains(path) }) { return .init(status: 1, output: "") }
    guard path == "/usr/bin/hdiutil" else { return await real.run(path, arguments) }
    guard arguments.first == "attach", let at = arguments.firstIndex(of: "-mountpoint") else {
      return .init(status: 0, output: "")
    }
    let to = URL(filePath: arguments[at + 1]).appending(path: "Xinu Host.app")
    let done = (try? FileManager.default.copyItem(at: inside, to: to)) != nil
    return .init(status: done ? 0 : 1, output: "")
  }
}

final class StubCheck: BuildChecking {
  let image = Mutex<PlaceFault?>(nil)
  let app = Mutex<PlaceFault?>(nil)
  func image(_ image: URL) async throws { if let why = self.image.withLock({ $0 }) { throw why } }
  func app(_ app: URL, _ release: ReleaseEntry, over runs: URL) async throws {
    if let why = self.app.withLock({ $0 }) { throw why }
  }
}

final class StubStarter: Starting {
  let isLoggedIn = Mutex(true)
  /// Switched off at launchd, as Stop leaves it.
  let isOff = Mutex(false)
  /// For each start whether the one that ran was ended.
  let starts = Mutex<[Bool]>([])
  func readiness() async -> StartReadiness {
    isOff.withLock { $0 } ? .off : isLoggedIn.withLock { $0 } ? .ready : .nobody
  }
  func start(ends: Bool) async -> Bool {
    starts.withLock { $0.append(ends) }
    return true
  }
  var count: Int { starts.withLock { $0.count } }
}

/// The clock of one start of the program of root. After the next start no time passes for the one before, as macOS runs
/// only one.
private struct ClockOfOneStart: HostClock {
  let clock: TestClock
  let isOver: @Sendable () -> Bool
  func now() -> Date { clock.now() }
  func sinceStart() -> SinceStart { clock.sinceStart() }
  func sleep(seconds: Double) async throws {
    try await clock.sleep(seconds: seconds)
    if isOver() { throw CancellationError() }
  }
}

/// One installation: its app, and what root keeps for it.
final class Site: Sendable {
  let scratch: Scratch
  /// Everything of it lies here.
  let root: URL
  let clock = TestClock()
  let check = StubCheck()
  let starter = StubStarter()
  let commands: ImageCommands
  let release: ReleaseEntry
  let image: URL
  /// Set: the folder is copied at every step, as it would lie there after a Mac that went off.
  let shots = Mutex<[String]>([])
  /// The step at which something goes wrong, and how often still.
  let breaks = Mutex<[String: Int]>([:])
  /// The disk has no room for the journal while the spare bytes lie there, or whatever is given up.
  let isFullUntilSpared = Mutex(false)
  let isFull = Mutex(false)
  /// The step from which on it is full.
  let fillsAt = Mutex<String?>(nil)
  let free = Mutex<Int>(100_000_000_000)
  /// The folder that does not come onto the disk, once.
  let unflushed = Mutex<String?>(nil)
  /// How often still the journal cannot be read.
  let unread = Mutex(0)
  /// How often the program of root was started for each folder.
  private let started = Mutex<[URL: Int]>([:])
  /// Which start of the Mac it is.
  let boot = Mutex("one")

  var app: URL { root.appending(path: "Applications/Xinu Host.app") }
  var work: URL { root.appending(path: "work") }

  init(_ name: String = "one", in given: Scratch? = nil, to version: String = "1.1.0") throws {
    scratch = try given ?? Scratch()
    root = scratch.url.appending(path: name)
    let new = scratch.url.appending(path: "\(name)-new/Xinu Host.app")
    try makeApp(root.appending(path: "Applications/Xinu Host.app"), "1.0.0", build: 1)
    try makeApp(new, version, build: 2)
    try FileManager.default.createDirectory(
      at: root.appending(path: "work"), withIntermediateDirectories: true)
    commands = ImageCommands(inside: new)
    image = scratch.url.appending(path: "\(name).dmg")
    let bytes = Data("the image of \(version)".utf8)
    try bytes.write(to: image)
    release = ReleaseEntry(
      bundleId: "org.example.host", version: version, build: 2,
      commit: String(repeating: "c", count: 40),
      sha256: SHA256.hash(data: bytes).map { String(format: "%02x", $0) }.joined(),
      size: bytes.count, minMacos: "27.0")
  }

  func placer(at folder: URL? = nil, takesShots: Bool = false) -> Placer {
    let at = folder ?? root
    var files = BuildFiles(
      app: at.appending(path: "Applications/Xinu Host.app"), work: at.appending(path: "work"),
      owner: getuid(), commands: commands)
    files.free = { [self] in free.withLock { $0 } }
    files.onFlush = { [self] folder in
      let fails = unflushed.withLock { name in
        guard name == folder.lastPathComponent else { return false }
        name = nil
        return true
      }
      if fails { throw POSIXError(.EIO) }
    }
    var journal = JournalFile(folder: at.appending(path: "work"))
    let spare = journal.spare
    journal.onWrite = { [self] in
      if isFull.withLock({ $0 }) || isFullUntilSpared.withLock({ $0 }) && exists(spare) {
        throw POSIXError(.ENOSPC)
      }
    }
    journal.onRead = { [self] in
      let fails = unread.withLock { left in
        guard left > 0 else { return false }
        left -= 1
        return true
      }
      if fails { throw POSIXError(.EIO) }
    }
    let start = started.withLock { started in
      started[at, default: 0] += 1
      return started[at]
    }
    let itsClock = ClockOfOneStart(clock: clock) { [self] in started.withLock { $0[at] != start } }
    var parts = Placer.Parts(
      files: files, journal: journal, check: check, starter: starter, clock: itsClock, version: "7")
    parts.boot = { [self] in boot.withLock { $0 } }
    parts.reached = { [self] step in
      if takesShots { try takeShot(step) }
      if fillsAt.withLock({ $0 }) == step { isFull.withLock { $0 = true } }
      let isBroken = breaks.withLock { breaks in
        guard let left = breaks[step], left > 0 else { return false }
        breaks[step] = left - 1
        return true
      }
      if isBroken { throw POSIXError(.EIO) }
    }
    return Placer(parts)
  }
  /// A copy has other marks than what it was copied from, so the journal in it gets those of the copy.
  private func takeShot(_ step: String) throws {
    let to = shot(step)
    try FileManager.default.copyItem(at: root, to: to)
    let file = JournalFile(folder: to.appending(path: "work"))
    var marks: [UInt64: UInt64] = [:]
    for place in ["Applications/Xinu Host.app", "work/staged.app", "work/other.app"] {
      if let was = mark(of: root.appending(path: place)) {
        marks[was] = mark(of: to.appending(path: place))
      }
    }
    var j = try file.read()
    if j.step != .none {
      (j.fromMark, j.toMark) = (j.fromMark.flatMap { marks[$0] }, j.toMark.flatMap { marks[$0] })
      try file.write(j)
    }
    shots.withLock { $0.append(step) }
  }
  func shot(_ step: String) -> URL { scratch.url.appending(path: "shot-\(step)") }

  func stage(_ placer: Placer, _ change: (inout ReleaseEntry) -> Void = { _ in }) async throws {
    var release = release
    change(&release)
    try await placer.stage(release, image: FileHandle(forReadingFrom: image))
  }
  func update(_ placer: Placer) async throws {
    try await stage(placer)
    try await placer.place(release.sha256)
  }
  /// The builds that are kept, by name. Nothing ever lies beside the app, where others may write.
  func kept(_ folder: URL? = nil) throws -> [String] {
    let names = { [root] (part: String) in
      try FileManager.default.contentsOfDirectory(
        atPath: path((folder ?? root).appending(path: part)))
    }
    #expect(try names("Applications") == ["Xinu Host.app"])
    return try names("work").filter { $0.hasSuffix(".app") }.sorted()
  }
  /// What an administrator does who installs a build.
  func byHand(_ version: String) throws {
    let new = scratch.url.appending(path: "by-hand-\(UUID().uuidString)/Xinu Host.app")
    try makeApp(new, version, build: 9)
    try FileManager.default.moveItem(at: app, to: new.appendingPathExtension("old"))
    try FileManager.default.moveItem(at: new, to: app)
  }
  /// From now on the image holds this build.
  func next(_ version: String, build: Int) throws {
    try FileManager.default.removeItem(at: commands.inside)
    try makeApp(commands.inside, version, build: build)
  }

  /// Lets time pass until something holds.
  func pass(_ seconds: Double = 5, until holds: () async throws -> Bool) async throws {
    var turns = 0
    while try await !holds() {
      turns += 1
      guard turns < 5000 else { throw CancellationError() }
      if clock.sleepers > 0 { clock.advance(seconds) }
      try? await Task.sleep(for: .milliseconds(2))
    }
  }
}

func fault(_ work: () async throws -> Void) async -> PlaceFault? {
  do {
    try await work()
    return nil
  } catch { return error as? PlaceFault }
}

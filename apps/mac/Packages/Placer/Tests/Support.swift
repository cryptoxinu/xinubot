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
  /// For each start whether the one that ran was ended.
  let starts = Mutex<[Bool]>([])
  func canStart() async -> Bool { isLoggedIn.withLock { $0 } }
  func start(ends: Bool) async -> Bool {
    starts.withLock { $0.append(ends) }
    return true
  }
  var count: Int { starts.withLock { $0.count } }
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
  let free = Mutex<Int>(100_000_000_000)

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
    var parts = Placer.Parts(
      files: files, journal: JournalFile(folder: at.appending(path: "work")), check: check,
      starter: starter, clock: clock)
    if takesShots {
      parts.reached = { [self] step in
        try FileManager.default.copyItem(at: root, to: shot(step))
        shots.withLock { $0.append(step) }
      }
    }
    return Placer(parts)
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
  /// Everything beside the app, by name.
  func beside(_ folder: URL? = nil) throws -> [String] {
    try FileManager.default.contentsOfDirectory(
      atPath: path((folder ?? root).appending(path: "Applications"))
    ).filter { $0 != "Xinu Host.app" }.sorted()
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

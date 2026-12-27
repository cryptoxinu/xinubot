import CryptoKit
import Foundation
import HelperTestSupport
import Synchronization
import Testing
import XinuProtocol

@testable import DaemonHost
@testable import HelperCore
@testable import Placer

/// Node, for the tests in which the real daemon runs. The job on GitHub names it; without it they are left out.
private let node = ProcessInfo.processInfo.environment["XINU_NODE"]

/// A file of this repository.
private func file(_ path: String) -> String {
  var root = URL(filePath: #filePath)
  for _ in 0..<6 { root.deleteLastPathComponent() }
  return root.appending(path: path).path(percentEncoded: false)
}

/// The owner's phone, which is a program of its own beside the daemon.
private actor Phone {
  struct Fault: Error { let text: String }
  private let process = Process()
  private let exit: AsyncStream<Int32>
  private let (input, output) = (Pipe(), Pipe())
  private var lines: AsyncLineSequence<FileHandle.AsyncBytes>.AsyncIterator
  /// How the daemon finds the releases.
  private(set) var args: [String] = []

  init(_ node: String, port: Int) throws {
    // Observe before launch. Even a phone that exits before we start waiting leaves its status.
    let (exit, sink) = AsyncStream.makeStream(of: Int32.self)
    self.exit = exit
    process.executableURL = URL(filePath: node)
    process.arguments = [file("daemon/test/support/phone-by-lines.ts"), String(port)]
    (process.standardInput, process.standardOutput) = (input, output)
    lines = output.fileHandleForReading.bytes.lines.makeAsyncIterator()
    process.terminationHandler = { child in
      sink.yield(child.terminationReason == .exit ? child.terminationStatus : -1)
      sink.finish()
    }
    try process.run()
  }
  func opens() async throws { args = try await next()["args"]?.strings ?? [] }

  @discardableResult
  func does(_ name: String, _ given: [String: String] = [:]) async throws -> JSONObject {
    let line = try JSONEncoder().encode(given.merging(["do": name]) { $1 })
    try input.fileHandleForWriting.write(contentsOf: line + Data("\n".utf8))
    let said = try await next()
    if case .string(let text)? = said["fault"] { throw Fault(text: "\(name): \(text)") }
    return said["done"]?.fields ?? [:]
  }
  private func next() async throws -> JSONObject {
    var own = lines
    defer { lines = own }
    guard let line = try await own.next(isolation: self) else { throw Fault(text: "it has ended") }
    return try JSONDecoder().decode(JSONValue.self, from: Data(line.utf8)).fields
  }
  func end() async throws -> Int32 {
    // EOF lets the phone close its connections and the release server. Waiting for the
    // termination handler leaves the Swift worker free and responds to cancellation.
    do {
      try input.fileHandleForWriting.close()
      return try await within(seconds: 10, SystemClock()) { [exit] in
        for await code in exit { return code }
        throw CancellationError()
      }
    } catch {
      if process.isRunning { process.terminate() }
      throw Fault(text: "phone shutdown: \(error)")
    }
  }
}
extension JSONValue {
  fileprivate var strings: [String] {
    guard case .array(let all) = self else { return [] }
    return all.compactMap { if case .string(let text) = $0 { text } else { nil } }
  }
}

/// Opens an image by copying the app that the test says is in it. The other tools of macOS are real.
private struct Images: CommandRunner {
  let real = SystemCommands(patience: 60)
  let inside: URL
  func run(_ path: String, _ arguments: [String]) async -> CommandResult? {
    guard path == "/usr/bin/hdiutil" else { return await real.run(path, arguments) }
    if arguments.first == "attach", let at = arguments.firstIndex(of: "-mountpoint") {
      let to = URL(filePath: arguments[at + 1]).appending(path: "Xinu Host.app")
      guard (try? FileManager.default.copyItem(at: inside, to: to)) != nil else {
        return .init(status: 1, output: "")
      }
    }
    return .init(status: 0, output: "")
  }
}
private struct Signed: BuildChecking {
  func image(_ image: URL) async throws {}
  func app(_ app: URL, _ release: ReleaseEntry, over runs: URL) async throws {}
}

/// Time that a test can let run.
private final class Hurry: HostClock {
  private let isFast = Mutex(false)
  private let passed = Mutex(0.0)
  func now() -> Date { Date().addingTimeInterval(passed.withLock { $0 }) }
  func sinceStart() -> SinceStart {
    SinceStart(start: "test", seconds: Int(now().timeIntervalSinceReferenceDate))
  }
  func sleep(seconds: Double) async throws {
    let isFast = isFast.withLock { $0 }
    try await Task.sleep(for: .seconds(isFast ? 0.01 : seconds))
    if isFast { passed.withLock { $0 += seconds } }
  }
  /// The next sleep of whoever waits here is the first fast one.
  func hurry(minutes: Double) async throws {
    let until = now().addingTimeInterval(minutes * 60)
    isFast.withLock { $0 = true }
    defer { isFast.withLock { $0 = false } }
    while now() < until { try await Task.sleep(for: .milliseconds(20)) }
  }
}

/// One Mac: what root does, what lies in the Applications folder, and the app that runs from there with its daemon. Every
/// part is the real one but for launchd, the notary and the signature of Apple, which no test has.
private actor JoinedMac: Starting {
  /// What is wrong with a build, by its version.
  private let faults: [String: [String]]
  private let scratch: Scratch
  private let node: String
  private let port: Int
  private let memory = HostMemory()
  private let vault = SoftwareHostKey()
  private let isAllowed: Bool
  let phone: Phone
  /// The versions that were started, one after the other.
  private(set) var started: [String] = []
  private var core: HostCore?
  private var judge: Task<Void, Never>?
  private var builds: BuildSwitch?
  private var isOff = false
  private let rootsClock = Hurry()
  private var placer: Placer?

  private var root: URL { scratch.url }
  private var app: URL { root.appending(path: "Applications/Xinu Host.app") }
  private var data: URL { root.appending(path: "data", directoryHint: .isDirectory) }

  init(node: String, faults: [String: [String]] = [:], startsAtLogin: Bool = true) async throws {
    (self.node, self.faults, isAllowed) = (node, faults, startsAtLogin)
    scratch = try Scratch()
    port = Int.random(in: 20_000..<40_000)
    phone = try Phone(node, port: port)
    try await phone.opens()
    let manager = FileManager.default
    for name in ["work", "data"] {
      try manager.createDirectory(
        at: root.appending(path: name), withIntermediateDirectories: true,
        attributes: [.posixPermissions: 0o700])
    }
    try Self.makeApp(app, "1.0.0")
    try Self.makeApp(inside, "1.1.0")
    let work = root.appending(path: "work")
    let placer = Placer(
      .init(
        files: BuildFiles(app: app, work: work, owner: getuid(), commands: Images(inside: inside)),
        journal: JournalFile(folder: work), check: Signed(), starter: self, clock: rootsClock,
        version: "1.0.0"))
    self.placer = placer
    try await placer.begin()
    await open()
  }
  private var inside: URL { root.appending(path: "image/Xinu Host.app") }

  private static func makeApp(_ at: URL, _ version: String) throws {
    let inside = at.appending(path: "Contents")
    try FileManager.default.createDirectory(at: inside, withIntermediateDirectories: true)
    let info = ["CFBundleShortVersionString": version]
    try PropertyListSerialization.data(fromPropertyList: info, format: .xml, options: 0)
      .write(to: inside.appending(path: "Info.plist"))
  }
  var version: String { text("CFBundleShortVersionString", of: app) ?? "" }

  // What launchd does.
  func readiness() async -> StartReadiness { isOff ? .off : .ready }
  func start(ends: Bool) async -> Bool {
    if core != nil && !ends { return true }
    await close()
    await open()
    return true
  }
  /// The menu of Xinu Host: "Stop everything", or "Quit Xinu Host". Then ten minutes pass for the program of root.
  func quits(isStop: Bool) async throws {
    if isStop { isOff = true }
    judge?.cancel()
    guard let core else { return }
    self.core = nil
    await core.end()
    if !isStop { await builds?.rests() }
    try await rootsClock.hurry(minutes: 10)
  }
  /// The owner opens it again.
  func opens() async {
    isOff = false
    await open()
  }
  func close() async {
    judge?.cancel()
    guard let core else { return }
    self.core = nil
    await core.end()
  }

  /// The app as `Assembly` puts it together.
  private func open() async {
    guard let placer else { return }
    let (version, quiet, clock, data) = (version, Quiet(), SystemClock(), data)
    started.append(version)
    guard let state = try? StateBox(storage: memory) else { return }
    let desk = UpdateDesk(
      .init(
        state: state, placer: placer, clock: clock, version: version,
        bundleId: "org.example.host", repository: "example/xinubot",
        staging: data.appending(path: "update/staging"),
        startsAtLogin: { [isAllowed] in isAllowed }))
    let posture = Posture(
      commands: quiet, home: data.path, privateFolders: [], programs: [], browsers: [],
      administrators: { nil })
    let monitor = HealthMonitor(
      state: state, posture: posture, commands: quiet, permissions: quiet, mac: quiet, clock: clock,
      version: version, profile: { nil })
    let service = HelperService(
      .init(
        state: state, secrets: Secrets(vault: memory), mac: quiet, sleep: quiet, notices: quiet,
        prompts: quiet, permissions: quiet, clock: clock, appVersion: version,
        posture: { monitor.postureRows() }, dates: { monitor.dateRows() }, wantsEnclave: false,
        handlers: ["vault": VaultSealer(host: vault, vault: memory, state: state, clock: clock)],
        updates: desk))
    let arguments =
      LaunchPlan.runtimeOptions + [file("daemon/test/support/update-child.ts")]
      + ["--data", data.path, "--port", String(port), "--trial", "1000"] + (faults[version] ?? [])
      + (await phone.args)
    let core = HostCore(
      .init(
        service: service, monitor: monitor, state: state, clock: clock, run: RunFolder(data: data),
        table: SystemProcesses(), launchd: StubLaunchd(),
        launcher: Launcher(
          plan: { [node] rescues in
            LaunchPlan(
              program: node, arguments: arguments + (rescues ? ["--rescue"] : []), data: data)
          }, log: { [log] in log.add($0) }), isOurs: { true }, notices: quiet, labels: []))
    self.core = core
    let builds = BuildSwitch(
      core: core, placer: placer, clock: clock, version: version,
      wayBack: { [kept = data.appending(path: "update/kept.json")] in .init(kept) },
      leave: { await core.end() })
    self.builds = builds
    desk.changes { change in Task { await builds.make(change) } }
    await core.begin()
    judge = Task { await builds.judge() }
  }
  let log = Lines()

  func pair() async throws {
    while true {
      if let core, let daemon = try? core.daemon(),
        let begun = try? await core.service.pairing.open(daemon)
      {
        try await phone.does("pair", ["qr": begun.qr])
        return
      }
      try await Task.sleep(for: .milliseconds(100))
    }
  }
  func placement() async throws -> Placement? { try await placer?.placement() }
  /// The versions that root keeps beside the one in place.
  func kept() throws -> [String] {
    let work = root.appending(path: "work")
    return try FileManager.default.contentsOfDirectory(atPath: work.path)
      .filter { $0.hasSuffix(".app") }
      .compactMap { text("CFBundleShortVersionString", of: work.appending(path: $0)) }
  }
  func end() async throws {
    print("joined: ending host")
    await close()
    print("joined: waiting for phone exit")
    #expect(try await phone.end() == 0)
  }
}

/// The two halves of an update in one test: no part of it plays the other one.
@Suite(
  "joined", .enabled(if: node != nil, "needs Node; runs on GitHub's Mac"), .serialized,
  .timeLimit(.minutes(3)))
struct JoinedTests {
  private func on(_ mac: JoinedMac, _ work: () async throws -> Void) async throws {
    do { try await work() } catch {
      Issue.record("\(error)\n\(mac.log.text.suffix(3000))")
    }
    try await mac.end()
  }

  @Test func aPhoneThatAlreadyFailedDoesNotCountAsACleanExit() async throws {
    let phone = try Phone("/usr/bin/false", port: 0)
    // Wait for EOF before asking for the exit status.
    await #expect(throws: Phone.Fault.self) { try await phone.opens() }
    #expect(try await phone.end() == 1)
  }

  @Test func oneSignatureOnThePhonePutsTheNewBuildInPlace() async throws {
    let mac = try await JoinedMac(node: #require(node))
    try await on(mac) {
      try await mac.pair()
      try await mac.phone.does("write", ["text": "before the update"])
      try await mac.phone.does("sign", ["version": "1.1.0"])
      let status = try await mac.phone.does("rests", ["state": "good"])
      #expect(status["current"]?.fields["version"] == .string("1.1.0"))
      #expect(status["previous"]?.fields["version"] == .string("1.0.0"))
      #expect(await mac.started == ["1.0.0", "1.1.0"])
      #expect(try await mac.placement()?.state == .good)
      #expect(try await mac.kept() == ["1.0.0"])
      // And the way back that the page offers is there.
      try await mac.phone.does("back", ["version": "1.0.0"])
      let back = try await mac.phone.does("rests", ["state": "went_back"])
      #expect(back["current"]?.fields["version"] == .string("1.0.0"))
      #expect(await mac.started == ["1.0.0", "1.1.0", "1.0.0"])
    }
  }

  @Test func aBuildThatFallsOnceTheBotsWorkGoesBackByItself() async throws {
    let mac = try await JoinedMac(
      node: #require(node), faults: ["1.1.0": ["--trial", "600000", "--falls", "200"]])
    try await on(mac) {
      try await mac.pair()
      try await mac.phone.does("sign", ["version": "1.1.0"])
      let status = try await mac.phone.does("rests", ["state": "went_back"])
      #expect(status["current"]?.fields["version"] == .string("1.0.0"))
      #expect(status["state"]?.fields["reason"] == .string("not_good"))
      #expect(await mac.started == ["1.0.0", "1.1.0", "1.0.0"])
      // It is called good too, so nobody waits for anything any more.
      while try await mac.placement()?.state != .back {
        try await Task.sleep(for: .milliseconds(100))
      }
      #expect(try await mac.kept().isEmpty)
    }
  }

  /// UP-12: whoever ends it in the trial keeps the update, and nothing opens by itself.
  @Test(arguments: [true, false])
  func whatTheOwnerEndsInTheTrialStaysEndedAndStaysThere(isStop: Bool) async throws {
    let mac = try await JoinedMac(
      node: #require(node), faults: ["1.1.0": ["--trial", "5000"]])
    try await on(mac) {
      try await mac.pair()
      try await mac.phone.does("sign", ["version": "1.1.0"])
      try await mac.phone.does("rests", ["state": "trial"])
      try await mac.quits(isStop: isStop)
      #expect(await mac.version == "1.1.0")
      #expect(await mac.started == ["1.0.0", "1.1.0"])
      #expect(try await mac.kept() == ["1.0.0"])
      await mac.opens()
      let status = try await mac.phone.does("rests", ["state": "good"])
      #expect(status["current"]?.fields["version"] == .string("1.1.0"))
      #expect(await mac.started == ["1.0.0", "1.1.0", "1.1.0"])
    }
  }

  @Test func withoutTheLoginItemNothingCloses() async throws {
    let mac = try await JoinedMac(node: #require(node), startsAtLogin: false)
    try await on(mac) {
      try await mac.pair()
      try await mac.phone.does("sign", ["version": "1.1.0"])
      let status = try await mac.phone.does("rests", ["state": "refused"])
      #expect(status["state"]?.fields["reason"] == .string("no_login_item"))
      #expect(await mac.started == ["1.0.0"])
      #expect(try await mac.placement()?.state == Placement.State.none)
    }
  }
}

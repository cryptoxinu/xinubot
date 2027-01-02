import Foundation
import HelperCore
import Synchronization
import Testing

@testable import DaemonHost

@Suite("clean-start") struct CleanStartTests {
  @Test func nothingOfOursReachesTheDaemon() async throws {
    setenv("NODE_OPTIONS", "--inspect", 1)
    setenv("DYLD_INSERT_LIBRARIES_TEST", "x", 1)
    defer {
      unsetenv("NODE_OPTIONS")
      unsetenv("DYLD_INSERT_LIBRARIES_TEST")
    }
    // An open file of ours, without the flag that would close it by itself.
    let open = Darwin.open("/dev/null", O_RDONLY)
    let high = fcntl(open, F_DUPFD, 40)
    defer {
      close(open)
      close(high)
    }
    let log = Lines()
    let script = """
      /usr/bin/env >&2; echo "folder=$(/bin/pwd)" >&2
      for n in 0 1 2 3 4 5 6 7 8 9 40 41; do
        if [ -e /dev/fd/$n ]; then echo "open=$n" >&2; fi
      done
      """
    let daemon = try shell(script, log: log).launch()
    #expect(await daemon.ended() == DaemonExit(code: 0))
    let lines = log.text.split(separator: "\n")
    let names = Set(
      lines.filter { !$0.hasPrefix("open=") }.compactMap { $0.split(separator: "=").first })
    // The shell adds the last three by itself.
    #expect(
      names.isSubset(of: [
        "HOME", "TMPDIR", "XDG_CACHE_HOME", "LANG", "PATH", "folder", "PWD", "SHLVL", "_",
      ]))
    #expect(names.isSuperset(of: ["HOME", "TMPDIR", "XDG_CACHE_HOME", "LANG", "PATH"]))
    #expect(lines.contains("folder=/"))
    #expect(lines.contains("PATH=/usr/bin:/bin:/usr/sbin:/sbin"))
    #expect(lines.filter { $0.hasPrefix("open=") } == ["open=0", "open=1", "open=2", "open=3"])
  }

  @Test func theChannelIsDescriptorThree() async throws {
    let daemon = try shell("read line <&3; echo \"got $line\" >&3").launch()
    daemon.channel.send(Data("hello".utf8))
    var lines: [String] = []
    for await line in daemon.channel.lines { lines.append(String(decoding: line, as: UTF8.self)) }
    #expect(lines == ["got hello"])
    #expect(await daemon.ended().code == 0)
  }

  /// Both sides read one list: what this gives, a release of the daemon takes (`process.test.ts`).
  @Test func theArgumentsAreThoseTheDaemonTakes() throws {
    struct Shared: Decodable {
      struct Case: Decodable {
        let name: String
        let port: Int?
        let host: String?
        let rescues: Bool
        let arguments: [String]
      }
      let folder: String
      let data: String
      let program: String
      let runtime: [String]
      let environment: [String]
      let cases: [Case]
    }
    var root = URL(filePath: #filePath)
    for _ in 0..<6 { root.deleteLastPathComponent() }
    let shared = try JSONDecoder().decode(
      Shared.self,
      from: Data(contentsOf: root.appending(path: "daemon/test/helper/start-arguments.json")))
    #expect(LaunchPlan.runtimeOptions == shared.runtime)
    #expect(shared.cases.count == 6)
    for one in shared.cases {
      let address = one.port.map { port in
        one.host.map { HostAddress(port: port, route: .published($0)) } ?? HostAddress(port: port)
      }
      let plan = LaunchPlan(
        files: DaemonFiles(folder: URL(filePath: shared.folder)),
        data: URL(filePath: shared.data, directoryHint: .isDirectory), address: address,
        rescues: one.rescues)
      #expect(plan.program == shared.program, "\(one.name)")
      #expect(plan.arguments == one.arguments, "\(one.name)")
      #expect(plan.environment.keys.sorted() == shared.environment, "\(one.name)")
    }
    #expect(HostAddress().port == 47615)
  }

  @Test func everythingTheDaemonIsGivenLiesUnderTheDataFolder() async throws {
    let scratch = try Scratch()
    let log = Lines()
    // A child of the daemon writes where its environment points, as a vendor's program does.
    let script = """
      /bin/sh -c 'for d in "$HOME" "$TMPDIR" "$XDG_CACHE_HOME"; do echo x > "$d/mark" && cd "$d" && /bin/pwd -P; done' >&2
      """
    let plan = LaunchPlan(program: "/bin/sh", arguments: ["-c", script], data: scratch.url)
    let daemon = try Launcher(plan: { _ in plan }, log: { log.add($0) }).launch()
    #expect(await daemon.ended() == DaemonExit(code: 0))
    let root = scratch.url.resolvingSymlinksInPath().path(percentEncoded: false)
    let places = log.text.split(separator: "\n").map(String.init)
    #expect(places.count == 3 && Set(places).count == 3)
    for place in places {
      #expect(
        place.replacing("/private/", with: "/").hasPrefix(root.replacing("/private/", with: "/")))
      #expect(fileFacts(place)?.mode == 0o700)
    }
  }

  @Test func allThreeProgramsUseOneDataFolder() throws {
    #expect(DataRoot.folder.path().hasSuffix("/Library/Application%20Support/XinuBot/"))
    var root = URL(filePath: #filePath)
    for _ in 0..<6 { root.deleteLastPathComponent() }
    let daemon = try String(contentsOf: root.appending(path: "daemon/src/main.ts"), encoding: .utf8)
    #expect(daemon.contains("join(homedir, '\(DataRoot.path.joined(separator: "', '"))')"))
    #expect(daemon.contains("join('\(DataVolume.base)', username, 'data')"))
    #expect(daemon.contains("existsSync(dirname(own))"))
    let tool = try String(
      contentsOf: root.appending(path: "apps/mac/StopTool/main.swift"), encoding: .utf8)
    #expect(tool.contains("RunFolder(data: DataRoot.folder)"))
  }

  /// Also when its place in there is gone: beginning anew in the home folder would look like a bot that forgot everything.
  @Test func theDataLiesInItsVolumeWhereThereIsOne() throws {
    let base = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString)
    defer { try? FileManager.default.removeItem(at: base) }
    #expect(DataVolume(base: base) == nil)
    #expect(DataRoot.folder(nil).path().hasSuffix("/XinuBot/"))
    let own = base.appending(path: NSUserName())
    try FileManager.default.createDirectory(at: own, withIntermediateDirectories: true)
    let found = DataRoot.folder(try #require(DataVolume(base: base)))
    #expect(
      found.path(percentEncoded: false) == own.appending(path: "data").path(percentEncoded: false)
        + "/")
  }

  @Test func aSignalEndsTheWholeGroup() async throws {
    let daemon = try shell("/bin/sleep 600 & echo ready >&3; wait").launch()
    for await _ in daemon.channel.lines { break }
    #expect(SystemProcesses().members(of: daemon.pid)?.count ?? 0 >= 2)
    daemon.signal(SIGKILL)
    #expect(await daemon.ended() == DaemonExit(code: nil))
    while SystemProcesses().members(of: daemon.pid)?.isEmpty != true { await Task.yield() }
  }

  @Test func theReasonOfAFailedStartIsRead() async throws {
    let line = #"{"event":"start.failed","step":"a","reason":"port_taken","message":"b"}"#
    let daemon = try shell("echo starting >&2; echo '\(line)' >&2; exit 75").launch()
    let exit = await daemon.ended()
    #expect(exit.code == 75)
    #expect(exit.failure == .init(step: "a", message: "b", reason: "port_taken"))
  }

  /// Of a fault that the daemon does not know its log has the code and no message.
  @Test(arguments: [
    (
      #"{"event":"start.failed","step":"restore","error":"disk_low","message":"the disk is full"}"#,
      DaemonExit.Failure(step: "restore", message: "the disk is full", error: "disk_low")
    ),
    (
      #"{"event":"start.failed","step":"restore","error":"ERR_SQLITE_ERROR"}"#,
      DaemonExit.Failure(
        step: "restore", message: "It failed with ERR_SQLITE_ERROR.", error: "ERR_SQLITE_ERROR")
    ),
  ]) func theFaultOfAFailedStartIsRead(line: String, failure: DaemonExit.Failure) async throws {
    let daemon = try shell("echo '\(line)' >&2; exit 1").launch()
    #expect(await daemon.ended() == DaemonExit(code: 1, failure: failure))
  }

  @Test func whatIsNotThereIsNotStarted() throws {
    let scratch = try Scratch()
    let plan = LaunchPlan(program: "/no/such/program", arguments: [], data: scratch.url)
    #expect(throws: LaunchFault.self) { try Launcher(plan: { _ in plan }, log: { _ in }).launch() }
  }
}

@Suite("planted-binary") struct PlantedBinaryTests {
  private let scratch: Scratch
  private var files: DaemonFiles { DaemonFiles(folder: scratch.url) }

  init() throws {
    scratch = try Scratch()
    try scratch.write("xinud", "runtime")
    try scratch.write("xinud.mjs", "script")
    try scratch.write("native/a.node", "module")
    try seal()
  }

  private func seal(also: [String] = []) throws {
    var manifest = DaemonFiles.Manifest(files: [:])
    for name in ["xinud", "xinud.mjs", "native/a.node"] + also {
      manifest.files[name] = DaemonFiles.digest(of: scratch.url.appending(path: name))
    }
    try JSONEncoder().encode(manifest).write(
      to: scratch.url.appending(path: DaemonFiles.manifestName))
  }

  @Test func theHelperNeedsTheSealedHouseProgram() throws {
    let data = try Scratch()
    #expect(try LaunchPlan.helperHouse(files: files, data: data.url) == nil)
    try scratch.write("xinu-house.mjs", "house")
    #expect(try LaunchPlan.helperHouse(files: files, data: data.url) == nil)
    try seal(also: ["xinu-house.mjs"])
    let plan = try #require(try LaunchPlan.helperHouse(files: files, data: data.url))
    #expect(plan.program == "/usr/bin/sandbox-exec")
    #expect(
      plan.arguments.suffix(2) == [
        "--dir", data.url.appending(path: "house").path(percentEncoded: false),
      ])
    #expect(plan.arguments.contains(files.runtime))
  }

  @Test func theSealedFilesPass() { #expect(files.areIntact()) }

  @Test func aChangedFileIsFound() throws {
    try scratch.write("native/a.node", "modulf")
    #expect(!files.areIntact())
  }

  @Test func anAddedFileIsFound() throws {
    try scratch.write("native/b.node", "x")
    #expect(!files.areIntact())
  }

  @Test func aMissingFileIsFound() throws {
    try FileManager.default.removeItem(at: scratch.url.appending(path: "native/a.node"))
    #expect(!files.areIntact())
  }

  @Test func aLinkIsFound() throws {
    let file = scratch.url.appending(path: "xinud.mjs")
    let other = try Scratch()
    try other.write("xinud.mjs", "script")
    try FileManager.default.removeItem(at: file)
    try FileManager.default.createSymbolicLink(
      at: file, withDestinationURL: other.url.appending(path: "xinud.mjs"))
    #expect(!files.areIntact())
  }

  @Test func withoutAManifestNothingPasses() throws {
    try FileManager.default.removeItem(at: scratch.url.appending(path: DaemonFiles.manifestName))
    #expect(!files.areIntact())
  }

  @Test func programsHaveAnAbsolutePath() async throws {
    // A fake tool in a folder that comes first is not looked at.
    try scratch.write("csrutil", "#!/bin/sh\necho status: disabled\n")
    let commands = SystemCommands()
    #expect(await commands.run("csrutil", []) == nil)
    #expect(await commands.run("/bin/echo", ["a"]) == CommandResult(status: 0, output: "a\n"))
  }

  @Test func onlyThePinnedSignerPasses() {
    let check = SystemCodeCheck()
    // Signed by Apple, so not by a team.
    #expect(!check.isSigned("/bin/sh", by: .init(team: "TEAM", identifier: "com.apple.sh")))
    #expect(!check.isSigned(files.runtime, by: .init(team: "TEAM", identifier: "a")))
    #expect(SigningIdentity(team: "A\" or true", identifier: "a").requirement == nil)
    #expect(SigningIdentity(team: "", identifier: "a").requirement == nil)
  }
}

@Suite("daemon-log") struct DaemonLogTests {
  /// What a device at home says must not push out what the daemon wrote.
  @Test func aProgramForOneDeviceWritesOnlySoMuch() {
    let lines = Lines()
    let launcher = HouseLauncher(log: { lines.add($0) }, most: 8)
    let one = launcher.first(8)
    one(Data("first\n".utf8))
    #expect(lines.text == "first\n")
    for _ in 0..<3 { one(Data("second\n".utf8)) }
    let whole = "first\nse\n{\"event\":\"log.too_much\"}\n"
    #expect(lines.text == whole)
    // The next program has its own measure.
    launcher.first(8)(Data("third\n".utf8))
    #expect(lines.text == whole + "third\n")
  }

  @Test func itKeepsTheFileAndTheOneBefore() throws {
    let scratch = try Scratch()
    let log = DaemonLog(folder: scratch.url, largest: 10)
    for word in ["first\n", "second\n", "third\n"] { log.write(Data(word.utf8)) }
    let read = { (name: String) in
      try String(contentsOf: scratch.url.appending(path: name), encoding: .utf8)
    }
    #expect(try read("daemon.log") == "third\n")
    #expect(try read("daemon.1.log") == "second\n")
    #expect(fileFacts(scratch.url.appending(path: "daemon.log").path())?.mode == 0o600)
  }

  @Test func aNewOneBeginsAfterThreeDays() throws {
    let scratch = try Scratch()
    let now = Mutex(Date())
    let later = { (days: Double) in now.withLock { $0 += days * 24 * 60 * 60 } }
    let begin = { DaemonLog(folder: scratch.url, now: { now.withLock { $0 } }) }
    let read = { (name: String) in
      try String(contentsOf: scratch.url.appending(path: name), encoding: .utf8)
    }
    let log = begin()
    log.write(Data("first\n".utf8))
    later(2)
    log.write(Data("second\n".utf8))
    #expect(try read("daemon.log") == "first\nsecond\n")
    later(2)
    log.write(Data("third\n".utf8))
    #expect(try read("daemon.log") == "third\n")
    #expect(try read("daemon.1.log") == "first\nsecond\n")
    // A host that starts again goes by the age of the file.
    later(4)
    begin().write(Data("fourth\n".utf8))
    #expect(try read("daemon.log") == "fourth\n")
    #expect(try read("daemon.1.log") == "third\n")
  }
}

import Foundation
import HelperTestSupport
import Synchronization
import Testing
import XinuProtocol

@testable import HelperCore

/// Answers as a well-kept Mac does, unless a test changes one.
final class FakeCommands: CommandRunner {
  let answers: Mutex<[String: CommandResult?]>
  init() {
    answers = Mutex([
      "fdesetup": .init(status: 0, output: "FileVault is On.\n"),
      "csrutil": .init(status: 0, output: "System Integrity Protection status: enabled.\n"),
      "socketfilterfw": .init(status: 0, output: "Firewall is enabled. (State = 1) \n"),
      "sysadminctl": .init(status: 0, output: "screenLock delay is immediate\n"),
      "autoLoginUser": .init(status: 1, output: "Could not find key 'autoLoginUser'"),
      "launchctl": .init(status: 113, output: "Could not find service"),
      // The server as it is: two people, an account of macOS, and root. Xinu Bot has an account of its own.
      "/Groups/admin": .init(
        status: 0, output: "GroupMembership: root one two _mbsetupuser\nNo such key: NestedGroups\n"
      ),
      "/Users": .init(
        status: 0, output: "_www 70\nroot 0\nnobody -2\none 501\ntwo 502\nbot 503\nguest 504\n"),
      "checkmembership": .init(status: 0, output: "user is not a member of the group\n"),
      "checkmembership -U one -G admin": .init(
        status: 0, output: "user is a member of the group\n"),
      "checkmembership -U two -G admin": .init(
        status: 0, output: "user is a member of the group\n"),
      "/Groups/com.apple.access_ssh": .init(
        status: 0, output: "GroupMembership: one two\nNo such key: NestedGroups\n"),
      "funnel": .init(status: 0, output: "{}"),
      "AutomaticallyInstallMacOSUpdates": .init(status: 0, output: "0\n"),
      "--json": .init(status: 0, output: #"{"Self":{"HostName":"a"}}"#),
    ])
  }
  func set(_ name: String, _ status: Int32, _ output: String) {
    answers.withLock { $0[name] = .some(CommandResult(status: status, output: output)) }
  }
  func fail(_ name: String) { answers.withLock { $0[name] = .some(nil) } }
  func run(_ path: String, _ arguments: [String]) async -> CommandResult? {
    #expect(path.hasPrefix("/"))
    let words = [String(path.split(separator: "/").last ?? "")] + arguments
    let all = answers.withLock { $0 }
    // All the words together first, so a test can answer one question alone.
    return ([arguments.joined(separator: " ")] + words).lazy.compactMap { all[$0] }.first ?? nil
  }
}

private let folder = "/data"
/// It is there, and this account may not look at it.
private let unreadable = "/unreadable/B.app"
private let goodFiles: [String: FileFacts] = [
  "/data": .init(mode: 0o700, owner: 503), "/Applications/X.app": .init(mode: 0o755, owner: 0),
  "/Applications": .init(mode: 0o775, owner: 0), "/home": .init(mode: 0o700, owner: 503),
  "/Applications/B.app": .init(mode: 0o775, owner: 0, group: 80),
]

private func findings(
  _ commands: FakeCommands, _ files: [String: FileFacts] = goodFiles,
  administrators: Set<String>? = ["one", "two"],
  browsers: [String] = ["/home/B.app", "/Applications/B.app"]
) async -> [String: PostureFinding] {
  let posture = Posture(
    commands: commands, files: { files[$0] }, isAbsent: { files[$0] == nil && $0 != unreadable },
    home: "/home", privateFolders: [folder],
    programs: ["/Applications/X.app", "/Applications"],
    browsers: browsers, user: 503, userName: "bot",
    administrators: { administrators })
  return Dictionary(uniqueKeysWithValues: await posture.read().findings.map { ($0.check, $0) })
}

@Suite("posture") struct PostureTests {
  @Test func aWellKeptMacHasNoFault() async {
    let all = await findings(FakeCommands())
    #expect(all.count == 14)
    #expect(all.values.allSatisfy { $0.state == .ok })
  }

  @Test(arguments: [
    ("filevault", "fdesetup", Int32(0), "FileVault is Off."),
    ("sip", "csrutil", 0, "System Integrity Protection status: disabled."),
    ("firewall", "socketfilterfw", 0, "Firewall is disabled. (State = 0)"),
    ("screen_lock", "sysadminctl", 0, "screenLock is off"),
    ("auto_login", "autoLoginUser", 0, "someone"),
    (
      "admins", "/Groups/admin", 0, "GroupMembership: root one two three\nNo such key: NestedGroups"
    ),
    ("own_account", "checkmembership -U bot -G admin", 0, "user is a member of the group"),
    ("public_route", "funnel", 0, #"{"Foreground":{"a":{"AllowFunnel":{"a:443":true}}}}"#),
  ])
  func eachProtectionThatIsOffIsNamed(check: String, tool: String, status: Int32, output: String)
    async
  {
    let commands = FakeCommands()
    commands.set(tool, status, output)
    let all = await findings(commands)
    #expect(all[check]?.state == .fault)
    #expect(all[check]?.critical == true)
    #expect(all.values.filter { $0.state != .ok }.count == 1)
    commands.fail(tool)
    #expect(await findings(commands)[check]?.state == .unknown)
    // Each says what it is about.
    let sentences = await findings(commands).values.filter { $0.state == .unknown }.map(\.sentence)
    #expect(Set(sentences).count == sentences.count)
    #expect(!sentences.contains { $0.contains("_") })
  }

  @Test func remoteLoginOnIsNeverCalledFine() async {
    let commands = FakeCommands()
    commands.set("launchctl", 0, "running")
    #expect(await findings(commands)["remote_login"]?.state == .unknown)
    commands.set(
      "/Groups/com.apple.access_ssh", 0,
      "GroupMembership: one two bot three\nNo such key: NestedGroups")
    #expect(await findings(commands)["remote_login"]?.state == .fault)
    commands.set("/Groups/com.apple.access_ssh", 56, "DS Error: -14136 (eDSRecordNotFound)")
    #expect(await findings(commands)["remote_login"]?.state == .fault)
    // Not known who may, so it is neither fine nor open to everybody.
    commands.set("/Groups/com.apple.access_ssh", 70, "DS Error: -14002")
    #expect(await findings(commands)["remote_login"]?.state == .unknown)
  }

  @Test func automaticRestartsAreNeverCritical() async {
    let commands = FakeCommands()
    commands.set("AutomaticallyInstallMacOSUpdates", 0, "1\n")
    let row = await findings(commands)["automatic_restarts"]
    #expect(row?.state == .fault && row?.critical == false)
    #expect(row?.sentence.contains("waits for your login") == true)
  }

  /// A later daemon names things that this app has never heard of.
  @Test func rowsThatAreNotKnownHereAreDrawn() {
    var inputs = HealthInputs()
    inputs.reported = [
      .init(
        component: "host.lid", title: "Lid", state: "closed_asleep",
        detail: "The Mac sleeps with its lid closed."),
      .init(component: "host.power", title: "Power", state: "on_battery"),
      .init(component: "host.sleep", title: "\n", state: "unknown"),
      .init(component: "host.power", state: "ok"),
      // The name of a row of this app's own.
      .init(component: "daemon", title: "Other", state: "ok"),
    ]
    let rows = healthRows(inputs)
    let shown = rows.suffix(5)
    #expect(shown.map(\.title) == ["Lid", "Power", nil, nil, "Other"])
    #expect(
      shown.map(\.sentence) == [
        "The Mac sleeps with its lid closed.", "on battery", "host.sleep: unknown",
        "host.power: ok", "ok",
      ])
    #expect(shown.map(\.weight) == [.fault, .fault, .notice, .fine, .fine])
    #expect(Set(rows.map(\.id)).count == rows.count)
  }

  @Test func aNumberFromACommandThatFailedSaysNothing() async {
    for text in ["1\n", "0\n"] {
      let commands = FakeCommands()
      commands.set("AutomaticallyInstallMacOSUpdates", 1, text)
      #expect(await findings(commands)["automatic_restarts"]?.state == .unknown)
    }
  }

  @Test func foldersThatOthersMayUseAreNamed() async {
    for bad in [
      FileFacts(mode: 0o755, owner: 503), .init(mode: 0o700, owner: 502),
      .init(mode: 0o700, owner: 503, hasExtraAccess: true),
    ] {
      for (path, check) in [(folder, "data_folder"), ("/home", "home_folder")] {
        let row = await findings(FakeCommands(), goodFiles.merging([path: bad]) { $1 })[check]
        #expect(row?.state == .fault && row?.critical == true)
      }
    }
    // An app that the installing administrator owns can be changed by that account.
    for bad in [FileFacts(mode: 0o775, owner: 0), .init(mode: 0o755, owner: 501)] {
      let files = goodFiles.merging(["/Applications/X.app": bad]) { $1 }
      #expect(await findings(FakeCommands(), files)["group_write"]?.state == .fault)
    }
    #expect(await findings(FakeCommands(), [:])["data_folder"]?.state == .unknown)
  }

  @Test func theListOfAdministratorsIsConfirmedOnce() async {
    // Never confirmed is not yet a fault, and nobody of macOS itself is named.
    let first = await findings(FakeCommands(), administrators: nil)["admins"]
    #expect(first?.state == .unknown)
    #expect(first?.sentence.contains("one and two") == true)
    #expect(first?.sentence.contains("_mbsetupuser") == false)
    let grown = await findings(FakeCommands(), administrators: ["one"])["admins"]
    #expect(grown?.state == .fault && grown?.critical == true)
    #expect(grown?.sentence.contains("two") == true && grown?.sentence.contains("one") == false)
    // One less is no fault.
    #expect(
      await findings(FakeCommands(), administrators: ["one", "two", "x"])["admins"]?.state == .ok)
  }

  private static let id = "0A1B2C3D-0000-4000-8000-0123456789AB"

  @Test func administratorsInsideAnotherGroupAreFound() async {
    let commands = FakeCommands()
    let direct = "GroupMembership: root one two\n"
    commands.set("/Groups/admin", 0, direct + "NestedGroups: \(Self.id)\n")
    commands.set(Self.id, 0, "helpers\t\tGeneratedUID = (\n    \"\(Self.id)\"\n)\n")
    // The inner group leads back, which must not go on for ever.
    commands.set("/Groups/helpers", 0, "GroupMembership: three\nNestedGroups: \(Self.id)\n")
    let found = await findings(commands)["admins"]
    #expect(found?.state == .fault)
    #expect(found?.sentence.contains("three") == true)
    // One link that cannot be followed makes the whole list unknown.
    commands.set("/Groups/helpers", 70, "")
    #expect(await findings(commands)["admins"]?.state == .unknown)
    commands.set(Self.id, 0, "")
    #expect(await findings(commands)["admins"]?.state == .unknown)
  }

  @Test func anAdministratorWhomNoListNamesIsFound() async {
    let commands = FakeCommands()
    commands.set("checkmembership -U guest -G admin", 0, "user is a member of the group")
    let found = await findings(commands)["admins"]
    #expect(found?.state == .fault && found?.sentence.contains("guest") == true)
    commands.fail("checkmembership -U guest -G admin")
    #expect(await findings(commands)["admins"]?.state == .unknown)
  }

  @Test func aListThatWasNotReadInFullIsUnknown() async {
    let bad: [(String, Int32, String)] = [
      ("/Groups/admin", 0, "GroupMembership: root one two\n"),
      ("/Groups/admin", 0, "No such key: GroupMembership\nNo such key: NestedGroups\n"),
      ("/Groups/admin", 1, "GroupMembership: root one two\nNo such key: NestedGroups\n"),
      ("/Groups/admin", 0, ""), ("/Users", 0, ""), ("/Users", 0, "one\n"),
      ("/Users", 1, "one 501\n"),
    ]
    for (question, status, output) in bad {
      let commands = FakeCommands()
      commands.set(question, status, output)
      if output.hasPrefix("No such key: G") {
        for name in ["one", "two"] {
          commands.set(
            "checkmembership -U \(name) -G admin", 0, "user is not a member of the group")
        }
      }
      #expect(await findings(commands)["admins"]?.state == .unknown, "\(question): \(output)")
    }
  }

  @Test func aToolThatFailedSaysNothingGood() async {
    for (check, tool, good) in [
      ("filevault", "fdesetup", "FileVault is On."), ("sip", "csrutil", "status: enabled"),
      ("firewall", "socketfilterfw", "Firewall is enabled."),
      ("screen_lock", "sysadminctl", "delay is 0"),
      ("own_account", "checkmembership -U bot -G admin", "is not a member"),
    ] {
      let commands = FakeCommands()
      commands.set(tool, 1, good)
      #expect(await findings(commands)[check]?.state == .unknown, "\(check)")
    }
  }

  @Test func anAccessListOnAProgramOrChromeIsNamed() async {
    for (path, check) in [
      ("/Applications/X.app", "group_write"), ("/Applications/B.app", "browser"),
    ] {
      let open = FileFacts(mode: 0o755, owner: 0, group: 80, hasExtraAccess: true)
      let files = goodFiles.merging([path: open]) { $1 }
      #expect(await findings(FakeCommands(), files)[check]?.state == .fault)
    }
  }

  @Test func aChromeThatCannotBeReadIsNotPassedOver() async {
    let row = await findings(FakeCommands(), browsers: [unreadable, "/Applications/B.app"])[
      "browser"]
    #expect(row?.state == .unknown)
    #expect(row?.sentence.contains("not installed") == false)
  }

  @Test func theBrowserBelongsToRootOrToThisAccount() async {
    let browser = { (facts: [String: FileFacts]) in
      await findings(FakeCommands(), goodFiles.merging(facts) { $1 })["browser"]
    }
    let shared = FileFacts(mode: 0o775, owner: 501, group: 80)
    #expect(await browser(["/Applications/B.app": shared])?.state == .fault)
    #expect(
      await browser(["/Applications/B.app": .init(mode: 0o777, owner: 0, group: 80)])?.state
        == .fault)
    #expect(
      await browser(["/Applications/B.app": .init(mode: 0o775, owner: 0, group: 20)])?.state
        == .fault)
    // One in the home folder goes first, so another account keeps its own.
    let own = FileFacts(mode: 0o755, owner: 503)
    #expect(await browser(["/home/B.app": own, "/Applications/B.app": shared])?.state == .ok)
    let files = goodFiles.filter { $0.key != "/Applications/B.app" }
    #expect(await findings(FakeCommands(), files)["browser"]?.state == .unknown)
  }

  @Test func onlyTheListThatWasShownIsConfirmed() async throws {
    let host = try TestHost()
    host.prompts.says { false }
    #expect(try await host.service.confirmAdministrators(["two", "one"]) == false)
    #expect(host.state.now.administrators == nil)
    host.prompts.says { true }
    #expect(try await host.service.confirmAdministrators(["two", "one"]))
    #expect(host.state.now.administrators == ["one", "two"])
    #expect(host.prompts.asked.withLock { $0.last } == .administrators(["one", "two"]))
  }

  @Test func aStateFromBeforeTheListIsStillRead() throws {
    let old = try JSONEncoder().encode(HelperState())
    #expect(!String(decoding: old, as: UTF8.self).contains("administrators"))
    #expect(try JSONDecoder().decode(HelperState.self, from: old).administrators == nil)
  }

  @Test func realFilesAreRead() throws {
    let path = URL.forTests.appending(path: UUID().uuidString)
    try FileManager.default.createDirectory(
      at: path, withIntermediateDirectories: false, attributes: [.posixPermissions: 0o700])
    defer {
      _ = chmod(path, "-N")
      try? FileManager.default.removeItem(at: path)
    }
    let facts = try #require(fileFacts(path.path()))
    #expect(facts.mode == 0o700 && facts.owner == getuid() && !facts.hasExtraAccess)
    // macOS puts "nobody may delete this" on each home folder. That opens nothing.
    try #require(chmod(path, "+a", "everyone deny delete") == 0)
    #expect(fileFacts(path.path())?.hasExtraAccess == false)
    try #require(chmod(path, "+a", "everyone allow list") == 0)
    #expect(fileFacts(path.path())?.hasExtraAccess == true)
    #expect(fileFacts("/no/such/path") == nil)
    #expect(fileIsAbsent("/no/such/path") && !fileIsAbsent(path.path()))
  }

  private func chmod(_ path: URL, _ words: String...) -> Int32 {
    let tool = Process()
    tool.executableURL = URL(filePath: "/bin/chmod")
    tool.arguments = words + [path.path()]
    try? tool.run()
    tool.waitUntilExit()
    return tool.terminationStatus
  }

  @Test func aCriticalFaultHoldsCredentialsBack() async throws {
    let host = try TestHost(posture: [.init(check: "sip", state: .fault, critical: true)])
    let wire = Wire(host.service)
    try await wire.greet()
    let answer = try await wire.call(
      "cred.stage_drop", .object(["stageId": .string(String(repeating: "A", count: 22))]))
    #expect(answer.object("error").object("data")["code"] == .string("policy_blocked"))
    await wire.close()
  }
}

@Suite("commands") struct CommandTests {
  /// The answer is given just before the tool is asked to end, and the tool writes down when that was. This test may hear
  /// of it seconds later, when all tests run at once.
  @Test func aToolThatWillNotEndIsUnknownInTimeAndEndedByForce() async throws {
    let mark = URL.forTests.appending(path: UUID().uuidString).path()
    let asked = mark + ".asked"
    defer { for file in [mark, asked] { try? FileManager.default.removeItem(atPath: file) } }
    let script = #"""
      trap 'echo $SECONDS > "$2"' TERM; echo $$ > "$1"; echo status: enabled; while :; do :; done
      """#
    #expect(
      await SystemCommands(patience: 2, grace: 1).run(
        "/bin/sh", ["-c", script, "sh", mark, asked]) == nil)
    func number(in file: String) throws -> Int32 {
      let text = try String(contentsOfFile: file, encoding: .utf8)
      return try #require(Int32(text.trimmingCharacters(in: .whitespacesAndNewlines)))
    }
    let pid = try number(in: mark)
    // Ended and collected as well, so the number is nobody's.
    while kill(pid, 0) == 0 { await Task.yield() }
    #expect(try number(in: asked) < 6)
  }

  @Test func aCancelledCheckDoesNotWait() async {
    let check = Task { await SystemCommands().run("/bin/sleep", ["600"]) }
    check.cancel()
    #expect(await check.value == nil)
  }

  @Test func aChildThatKeepsThePipeDoesNotKeepUs() async {
    let answer = await SystemCommands(patience: 5).run(
      "/bin/sh", ["-c", "/bin/sleep 6 & echo done; exit 3"])
    #expect(answer == CommandResult(status: 3, output: "done\n"))
  }
}

@Suite("address") struct AddressTests {
  private func route(_ output: String, status: Int32 = 0) -> HostAddress.Route {
    HostAddress.read(.init(status: status, output: output), port: 47615).route
  }
  private func site(_ name: String, _ path: String, _ target: String) -> String {
    #"{"Web":{"\#(name)":{"Handlers":{"\#(path)":{"Proxy":"\#(target)"}}}}}"#
  }

  @Test func onlyARouteToOurPortCounts() {
    let ours = "http://127.0.0.1:47615"
    #expect(route(site("mac.example.net:443", "/", ours)) == .published("mac.example.net"))
    #expect(route(site("mac.example.net:8443", "/", ours)) == .published("mac.example.net:8443"))
    #expect(route(site("mac.example.net:443", "/", "http://127.0.0.1:80")) == .notPublished)
    #expect(route(site("mac.example.net:443", "/x", ours)) == .notPublished)
    #expect(route(site("--data /tmp:443", "/", ours)) == .notPublished)
    #expect(route("{}") == .notPublished)
    #expect(route("no", status: 1) == .notKnown)
    #expect(route("not json") == .notKnown)
    #expect(HostAddress.read(nil, port: 1).route == .notKnown)
  }

  @Test func theCommandReplacesNobodysRoute() {
    // Another program has the usual port. Ours is never one that the client can open to the internet.
    let other = site("mac.example.net:443", "/", "http://127.0.0.1:80")
    let address = HostAddress.read(.init(status: 0, output: other), port: 47616)
    #expect(address.command?.hasSuffix("serve --bg --https=47616 47616") == true)
    // A port taken without a website is taken as well.
    let plain = #"{"TCP":{"47616":{"TCPForward":"127.0.0.1:22"}}}"#
    var inputs = HealthInputs()
    inputs.address = HostAddress.read(.init(status: 0, output: plain), port: 47616)
    #expect(inputs.address.command == nil)
    let row = healthRows(inputs).first { $0.component == "address" }
    #expect(row?.state == "no_port" && row?.sentence.contains("serve") == false)
  }

  /// `open.internet`: only our own address counts here. Another program's is a finding of the posture.
  @Test func anAddressOpenToTheInternetIsRed() {
    let ours = "http://127.0.0.1:47615"
    let paths = #""Handlers":{"/":{"Proxy":"\#(ours)"}}"#
    for (open, isPublic) in [
      (#"{"mac.example.net:47615":true}"#, true), (#"{"mac.example.net:443":true}"#, false),
      (#"{"mac.example.net:47615":false}"#, false),
    ] {
      let output = #"{"Web":{"mac.example.net:47615":{\#(paths)}},"AllowFunnel":\#(open)}"#
      var inputs = HealthInputs()
      inputs.address = HostAddress.read(.init(status: 0, output: output), port: 47615)
      let row = healthRows(inputs).first { $0.component == "address" }
      #expect(row?.state == (isPublic ? "public" : "ok"))
      #expect(row?.weight == (isPublic ? .critical : .fine))
    }
  }

  @Test func aPortOpenToOthersIsRed() {
    var inputs = HealthInputs()
    #expect(!healthRows(inputs).contains { $0.component == "ports" })
    inputs.openPorts = ["*:47615"]
    let row = healthRows(inputs).first { $0.component == "ports" }
    #expect(row?.weight == .critical && row?.sentence.contains("*:47615") == true)
  }

  @Test func shortMemoryIsARow() {
    let gigabyte = 1024 * 1024 * 1024
    for (free, pressure, isThere) in [(7, 1, false), (6, 1, true), (20, 2, true)] {
      var inputs = HealthInputs()
      inputs.memory = HostMemory(
        freeBytes: free * gigabyte, pressure: pressure, swappedOutBytes: 0)
      #expect(healthRows(inputs).contains { $0.component == "memory" } == isThere)
    }
  }

  @Test func aNameTheOwnerEnteredServesWhereTheClientBelongsToAnotherAccount() {
    let entered = HostAddress.read(nil, port: 47615, entered: "mac.example.net")
    #expect(entered.route == .entered("mac.example.net") && entered.name == "mac.example.net")
    // What the client itself says goes first.
    let ours = CommandResult(
      status: 0, output: site("mac.example.net:8443", "/", "http://127.0.0.1:47615"))
    #expect(
      HostAddress.read(ours, port: 47615, entered: "x.example.net").name == "mac.example.net:8443")
    let none = CommandResult(status: 0, output: "{}")
    #expect(
      HostAddress.read(none, port: 47615, entered: "x.example.net").route == .notPublished)
    for bad in ["", "--data", "a b", "https://mac.example.net", "mac.example.net:123456", "mac"] {
      #expect(HostAddress.read(nil, port: 47615, entered: bad).route == .notKnown)
    }
  }

  @Test func theOwnerIsShownTheCommandAndTheChange() {
    var inputs = HealthInputs()
    let row = { (inputs: HealthInputs) in healthRows(inputs).first { $0.component == "address" } }
    #expect(row(inputs)?.weight == .notice)
    inputs.address.route = .notPublished
    #expect(row(inputs)?.sentence.hasSuffix("serve --bg --https=47615 47615") == true)
    inputs.startedWith = inputs.address
    inputs.address.route = .published("mac.example.net")
    #expect(row(inputs)?.state == "changed")
    inputs.startedWith = inputs.address
    #expect(row(inputs)?.state == "ok")
  }

  /// A Mac whose only addresses are of IPv6 has internet and direct ways, and reaches no relay (change 1184).
  @Test func withoutARelayTheDirectWayIsNamed() {
    let sentence = LinkHealth.noRelay.sentence
    #expect(sentence.hasPrefix("No relay can be reached from this Mac now"))
    #expect(sentence.contains("a direct way leads here"))
    #expect(!sentence.contains("internet"))
  }

  /// With the link there is nothing for the owner to set up, and no text names a private network.
  @Test func theLinkTakesThePlaceOfTheAddress() {
    var inputs = HealthInputs()
    inputs.address.route = .notPublished
    let states: [(LinkHealth, String, HealthRow.Weight)] = [
      (.waiting, "waiting", .notice), (.starting, "starting", .notice), (.on, "ok", .fine),
      (.noRelay, "no_relay", .fault), (.down, "down", .fault), (.blocked, "blocked", .fault),
      (.isolated, "isolated", .notice), (.off("The path is too long."), "off", .fault),
    ]
    for (link, state, weight) in states {
      inputs.link = link
      let row = healthRows(inputs).first { $0.component == "address" }
      #expect(row?.state == state && row?.weight == weight)
      let step = setupSteps(inputs, startsAtLogin: true).first { $0.id == "address" }
      #expect(step?.isDone == (link == .on))
      for text in [row?.sentence, step?.title, step?.sentence] {
        #expect(text?.lowercased().contains("private network") == false)
        #expect(text?.contains("serve") == false)
      }
    }
  }
}

@Suite("health-states") struct HealthStateTests {
  /// Every word of the daemon about its backups. The lists are those of `backup-runs`, the ledger and the restore.
  @Test(arguments: [
    (
      "backup",
      [
        "ok": HealthRow.Weight.fine, "running": .fine, "not_configured": .notice,
        "prune_pending": .notice, "late": .fault, "destination_missing": .fault,
        "destination_full": .fault, "failed": .fault, "superseded": .critical,
      ]
    ),
    ("ledger", ["ok": .fine, "behind": .notice, "corrupt": .critical]),
    ("restore_test", ["ok": .fine, "never": .notice, "drill_due": .notice, "failed": .fault]),
    (
      "restore",
      [
        "none": .fine, "begun": .notice, "claimed": .notice, "awaiting_owner": .fault,
        "failed": .critical,
      ]
    ),
  ])
  func theBackupsSpeakInSentences(component: String, states: [String: HealthRow.Weight]) {
    for (state, weight) in states {
      let row = row(component) { $0.reported = [.init(component: component, state: state)] }
      #expect(row?.weight == weight && row?.state == state)
      #expect(row?.sentence.hasSuffix(".") == true && row?.sentence.contains("_") == false)
    }
    // A word that this app does not know is not called fine.
    let other = row(component) { $0.reported = [.init(component: component, state: "new_word")] }
    #expect(component == "restore" ? other?.weight == .notice : other?.weight == .fault)
  }

  /// GA-18 and AP-30: what `daemon.status` says of a full backup disk, a damaged ledger and a restore, once each. The words
  /// are those of `status.backup` in `daemon/test/helper/module.test.ts`.
  @Test func whatTheDaemonSaysOfItsBackupsIsThereOnce() throws {
    let json = """
      {"serving":true,"port":1,"paused":false,"epoch":1,"counts":{},"components":[
      {"component":"backup","state":"destination_full"},{"component":"ledger","state":"corrupt"},
      {"component":"restore_test","state":"never"},{"component":"restore","state":"begun"}]}
      """
    let status = try JSONDecoder().decode(DaemonStatus.self, from: Data(json.utf8))
    var inputs = HealthInputs()
    inputs.daemon = .running
    inputs.reported = try #require(status.components)
    let returns = "Xinu Bot is being brought back from a backup."
    let sentences = { healthRows(inputs).map(\.sentence) }
    for sentence in [
      "The backup disk is full.", "The list of what you deleted was damaged and is made again.",
      "No backup was tried out yet.", returns,
    ] {
      #expect(sentences().filter { $0 == sentence }.count == 1, "\(sentence)")
    }
    // The row of the daemon says it already.
    inputs.daemon = .restoring
    #expect(sentences().filter { $0 == returns }.count == 1)
  }

  /// AP-30: macOS allows the folder, and none was chosen.
  @Test func thatTheFolderMayBeUsedIsNoBackup() {
    var inputs = HealthInputs()
    inputs.permissions = [namespace(.ok, name: "backup")]
    inputs.reported = [.init(component: "backup", state: "not_configured")]
    let rows = healthRows(inputs).filter { $0.component.hasSuffix("backup") }
    #expect(
      rows.map(\.sentence) == [
        "Xinu Bot may use the backup folder.",
        "There is no backup yet. Choose a place in Backup.",
      ])
    #expect(rows.map(\.weight) == [.fine, .notice])
  }

  /// Beside the link, whose own row says it, and alone in a build without one.
  @Test func whatTheDaemonSaysOfTheLinkIsThereOnce() {
    var inputs = HealthInputs()
    inputs.reported = [.init(component: "link", state: "off", detail: "The path is too long.")]
    let said = { (i: HealthInputs) in
      healthRows(i).filter { $0.sentence == "The path is too long." }.map(\.component)
    }
    #expect(said(inputs) == ["link"])
    inputs.link = .off("The path is too long.")
    #expect(said(inputs) == ["address"])
  }

  /// It is the first thing to read, and the menu names it.
  @Test func aFullDiskStandsFirst() {
    var inputs = HealthInputs()
    #expect(diskLine(healthRows(inputs)) == nil)
    let update = HealthComponent(component: "update", state: "ok")
    for (state, weight, word) in [
      ("degraded", HealthRow.Weight.fault, "nearly full"), ("critical", .critical, "is full"),
    ] {
      inputs.reported = [update, .init(component: "disk", state: state, detail: "No room.")]
      let rows = healthRows(inputs)
      #expect(rows.first?.component == "disk" && rows.first?.sentence == "No room.")
      #expect(rows.first?.weight == weight)
      #expect(rows.filter { $0.component == "disk" }.count == 1)
      #expect(diskLine(rows)?.contains(word) == true)
    }
  }

  private func row(_ component: String, _ change: (inout HealthInputs) -> Void) -> HealthRow? {
    var inputs = HealthInputs()
    change(&inputs)
    return healthRows(inputs).first { $0.component == component }
  }
  private func namespace(_ permission: Permission, name: String = "apple.calendar", on: Bool = true)
    -> HelperNamespace
  {
    .init(name: name, switchOn: on, permission: .init(rawValue: permission.rawValue))
  }

  @Test func eachStateHasItsRow() {
    #expect(row("host") { $0.restarted = true }?.state == "restarted")
    #expect(row("daemon") { _ in }?.state == "starting")
    #expect(row("daemon") { $0.daemon = .down("It failed.") }?.sentence == "It failed.")
    #expect(row("daemon") { $0.daemon = .stopped }?.state == "stopped")
    #expect(row("session") { $0.locked = true }?.state == "locked")
    // Another account at the screen is how it usually is, and nothing the owner must see to.
    #expect(row("session") { $0.atScreen = false }?.weight == .notice)
    #expect(row("helper_signature") { $0.signatureFault = true }?.weight == .critical)
    let calendar = "permission.apple.calendar"
    #expect(row(calendar) { $0.permissions = [namespace(.missing)] }?.state == "missing")
    #expect(row(calendar) { $0.permissions = [namespace(.notAsked, on: false)] } == nil)
    let lost = row(calendar) {
      $0.permissions = [namespace(.missing)]
      $0.lastGood = ["apple.calendar": "1"]
      $0.version = "2"
    }
    #expect(lost?.state == "lost_after_update")
    let fault = PostureFinding(check: "sip", state: .fault, critical: true, sentence: "Off.")
    #expect(row("posture.sip") { $0.posture = [fault] }?.weight == .critical)
    let unknown = PostureFinding(check: "sip", state: .unknown, critical: true, sentence: "?")
    #expect(row("posture.sip") { $0.posture = [unknown] }?.weight == .notice)
    for (name, state) in [
      ("module.engine", "starting"), ("module.engine", "degraded"), ("disk", "degraded"),
      ("disk", "critical"),
      ("audit", "broken"), ("job.backup", "failing"), ("accounts", "needs_sign_in"),
    ] {
      let row = row(name) { $0.reported = [.init(component: name, state: state)] }
      #expect(row?.state == state)
      #expect(row?.sentence.isEmpty == false && row?.weight != .fine)
    }
    let near = row("dates") {
      $0.dates.rows = [
        .init(kind: "k", name: "A key", at: $0.now.millis + 86_400_000, action: "Do.")
      ]
    }
    #expect(near?.state == "near")
    let far = row("dates") {
      $0.dates.rows = [.init(kind: "k", name: "A key", at: $0.now.millis * 2, action: "Do.")]
    }
    #expect(far == nil)
  }

  @Test func eachDateIsARowOfItsOwn() {
    var inputs = HealthInputs()
    inputs.dates.rows = ["One key", "Another key"].map {
      .init(kind: "k", name: $0, at: inputs.now.millis + 86_400_000, action: "Do.")
    }
    let ids = healthRows(inputs).filter { $0.component == "dates" }.map(\.id)
    #expect(ids.count == 2 && Set(ids).count == 2)
    inputs.dates.rows.reverse()
    #expect(Set(healthRows(inputs).filter { $0.component == "dates" }.map(\.id)) == Set(ids))
  }

  @Test func textingShowsTheCarefulForm() {
    let row = row("permission.apple.messages") {
      $0.permissions = [namespace(.ok, name: "apple.messages")]
    }
    #expect(row?.sentence == Texting.row)
    // Rule 22: it names the button that the owner will press.
    #expect(row?.sentence.contains("Copy and open Messages") == true)
  }

  @Test func onceTheTestTextLeftTheRowSaysThatTextsCanBeSent() {
    let row = row("permission.apple.messages") {
      $0.permissions = [namespace(.ok, name: "apple.messages")]
      $0.textsLeave = true
    }
    #expect(row?.sentence == Texting.works)
  }

  @Test func theCheckAsksNoPermission() async throws {
    let host = try TestHost()
    host.permissions.states.withLock { $0["apple.calendar"] = .ok }
    let commands = FakeCommands()
    let posture = Posture(
      commands: commands, files: { goodFiles[$0] }, home: "/home", privateFolders: [], programs: [],
      browsers: [], administrators: { nil })
    let monitor = { @Sendable () in
      HealthMonitor(
        state: host.state, posture: posture, commands: commands, permissions: host.permissions,
        mac: host.mac, clock: host.clock, version: "1", profile: { nil })
    }
    let first = monitor()
    await first.check()
    #expect(first.inputs().restarted == false)
    #expect(host.state.now.lastGood == ["apple.calendar": "1"])
    #expect(first.postureRows().count == 14)
    host.mac.boot.withLock { $0 += 1000 }
    #expect(monitor().inputs().restarted == false)
    host.mac.boot.withLock { $0 += 3_600_000 }
    #expect(monitor().inputs().restarted)
    #expect(monitor().inputs().restarted == false)
    // A fault shows within one cycle.
    let loop = Task { await first.run() }
    await until { host.clock.sleepers == 1 }
    commands.set("fdesetup", 0, "FileVault is Off.")
    host.clock.advance(HealthMonitor.interval)
    await until { first.postureRows().contains { $0.state == .fault } }
    loop.cancel()
    await loop.value
    #expect(host.permissions.prompts.withLock { $0 } == 0)
    #expect(host.prompts.asked.withLock { $0.isEmpty })
  }
}

@Suite("dates") struct DateTests {
  private func profile(_ end: String) -> Data {
    Data([0x30, 0x80, 0xFF])
      + Data(
        """
        <?xml version="1.0" encoding="UTF-8"?><plist version="1.0"><dict>\
        <key>ExpirationDate</key><date>\(end)</date></dict></plist>
        """.utf8) + Data([0, 1, 2])
  }

  @Test func eachSourceGivesItsRow() {
    let status = CommandResult(
      status: 0, output: #"{"Self":{"KeyExpiry":"2027-03-01T10:20:30.123456Z"}}"#)
    let dates = HostDates.read(
      profile: profile("2027-02-01T00:00:00Z"), network: status, membershipEnds: 5)
    #expect(dates.rows.map(\.kind) == ["mac_profile", "network_key", "membership"])
    #expect(dates.rows.map(\.at) == [1_801_440_000_000, 1_803_896_430_000, 5])
    #expect(dates.notKnown.isEmpty)
  }

  @Test func aSourceThatFailsHidesNoOther() {
    let dates = HostDates.read(profile: Data("no".utf8), network: nil, membershipEnds: 5)
    #expect(dates.rows.map(\.kind) == ["membership"])
    #expect(dates.notKnown == ["Mac profile", "Private-network key"])
  }

  @Test func aKeyThatNeverEndsHasNoRow() {
    let dates = HostDates.read(
      profile: nil, network: .init(status: 0, output: #"{"Self":{}}"#), membershipEnds: nil)
    #expect(dates.rows.isEmpty)
    #expect(dates.notKnown == ["Developer membership"])
  }
}

@Suite("switches-default-off") struct SwitchTests {
  @Test func allAreOffAfterTheInstall() throws {
    let host = try TestHost()
    let rows = host.service.switches.rows()
    #expect(rows.count == 7)
    #expect(rows.allSatisfy { !$0.switchOn })
    #expect(!host.service.switches.isOn(Switches.textGrants))
  }

  @Test func grantTurnsOneOnAndARefusalLeavesItOff() async throws {
    let host = try TestHost()
    let switches = host.service.switches
    #expect(try await switches.turnOn("apple.calendar"))
    #expect(host.state.now.switches == ["apple.calendar"])
    #expect(host.permissions.prompts.withLock { $0 } == 1)
    host.permissions.grants.withLock { $0 = false }
    #expect(try await switches.turnOn("apple.contacts") == false)
    #expect(host.state.now.switches == ["apple.calendar"])
    #expect(try await switches.turnOff("apple.calendar"))
    #expect(host.state.now.switches.isEmpty)
    #expect(host.prompts.asked.withLock { $0.isEmpty })
    #expect(await lateCode { try await switches.turnOn("system") } == .notFound)
  }

  /// R-546: without backups the next loss is for good.
  @Test func theBackupsAreTurnedOffByTheOwnerAlone() async throws {
    let host = try TestHost()
    let switches = host.service.switches
    try switches.turnOnBackup()
    host.prompts.says { false }
    #expect(try await !switches.turnOff("backup") && switches.isOn("backup"))
    host.prompts.says { true }
    #expect(try await switches.turnOff("backup") && !switches.isOn("backup"))
    #expect(host.prompts.asked.withLock { $0 } == [.stopBackups, .stopBackups])
  }

  @Test func textsWithoutAskingNeedLocalAuthentication() async throws {
    let name = Switches.textGrants
    let host = try TestHost()
    host.prompts.says { false }
    #expect(try await host.service.switches.turnOn(name) == false)
    host.prompts.says { true }
    #expect(try await host.service.switches.turnOn(name))
    #expect(host.prompts.asked.withLock { $0.count } == 2)
    #expect(host.permissions.prompts.withLock { $0 } == 0)
  }
}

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
      "/Groups/admin": .init(status: 0, output: "GroupMembership: root one\n"),
      "/Groups/com.apple.access_ssh": .init(status: 0, output: "GroupMembership: one\n"),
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
    return words.lazy.compactMap { all[$0] }.first ?? nil
  }
}

private let folder = "/data"
private let goodFiles: [String: FileFacts] = [
  "/data": .init(mode: 0o700, owner: 501), "/Applications/X.app": .init(mode: 0o755, owner: 501),
  "/Applications": .init(mode: 0o775, owner: 0),
]

private func findings(_ commands: FakeCommands, _ files: [String: FileFacts] = goodFiles) async
  -> [String: PostureFinding]
{
  let posture = Posture(
    commands: commands, files: { files[$0] }, privateFolders: [folder],
    programs: ["/Applications/X.app", "/Applications"], user: 501)
  return Dictionary(uniqueKeysWithValues: await posture.read().map { ($0.check, $0) })
}

@Suite("posture") struct PostureTests {
  @Test func aWellKeptMacHasNoFault() async {
    let all = await findings(FakeCommands())
    #expect(all.count == 11)
    #expect(all.values.allSatisfy { $0.state == .ok })
  }

  @Test(arguments: [
    ("filevault", "fdesetup", Int32(0), "FileVault is Off."),
    ("sip", "csrutil", 0, "System Integrity Protection status: disabled."),
    ("firewall", "socketfilterfw", 0, "Firewall is disabled. (State = 0)"),
    ("screen_lock", "sysadminctl", 0, "screenLock is off"),
    ("auto_login", "autoLoginUser", 0, "someone"),
    ("admins", "/Groups/admin", 0, "GroupMembership: root one two"),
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
    commands.set("/Groups/com.apple.access_ssh", 0, "GroupMembership: one two")
    #expect(await findings(commands)["remote_login"]?.state == .fault)
    commands.set("/Groups/com.apple.access_ssh", 56, "not found")
    #expect(await findings(commands)["remote_login"]?.state == .fault)
  }

  @Test func automaticRestartsAreNeverCritical() async {
    let commands = FakeCommands()
    commands.set("AutomaticallyInstallMacOSUpdates", 0, "1\n")
    let row = await findings(commands)["automatic_restarts"]
    #expect(row?.state == .fault && row?.critical == false)
    #expect(row?.sentence.contains("waits for your login") == true)
  }

  @Test func foldersThatOthersMayUseAreNamed() async {
    for bad in [
      FileFacts(mode: 0o755, owner: 501), .init(mode: 0o700, owner: 502),
      .init(mode: 0o700, owner: 501, hasExtraAccess: true),
    ] {
      let files = goodFiles.merging([folder: bad]) { $1 }
      #expect(await findings(FakeCommands(), files)["data_folder"]?.state == .fault)
    }
    let files = goodFiles.merging(["/Applications/X.app": .init(mode: 0o775, owner: 501)]) { $1 }
    #expect(await findings(FakeCommands(), files)["group_write"]?.state == .fault)
    #expect(await findings(FakeCommands(), [:])["data_folder"]?.state == .unknown)
  }

  @Test func realFilesAreRead() throws {
    let path = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString)
    try FileManager.default.createDirectory(
      at: path, withIntermediateDirectories: false, attributes: [.posixPermissions: 0o700])
    defer { try? FileManager.default.removeItem(at: path) }
    #expect(fileFacts(path.path()) == FileFacts(mode: 0o700, owner: getuid()))
    #expect(fileFacts("/no/such/path") == nil)
  }

  @Test func aCriticalFaultHoldsCredentialsBack() async throws {
    let host = try TestHost(posture: [.init(check: "sip", state: .fault, critical: true)])
    try host.state.change { $0.switches = ["cred"] }
    let wire = Wire(host.service)
    try await wire.greet()
    let answer = try await wire.call("cred.account_list", .object([:]))
    #expect(answer.object("error").object("data")["code"] == .string("policy_blocked"))
    await wire.close()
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
    let other = site("mac.example.net:443", "/", "http://127.0.0.1:80")
    let address = HostAddress.read(.init(status: 0, output: other), port: 47616)
    #expect(address.command.hasSuffix("serve --bg --https=8443 47616"))
  }

  @Test func theOwnerIsShownTheCommandAndTheChange() {
    var inputs = HealthInputs()
    let row = { (inputs: HealthInputs) in healthRows(inputs).first { $0.component == "address" } }
    #expect(row(inputs)?.weight == .notice)
    inputs.address.route = .notPublished
    #expect(row(inputs)?.sentence.hasSuffix("serve --bg 47615") == true)
    inputs.startedWith = inputs.address
    inputs.address.route = .published("mac.example.net")
    #expect(row(inputs)?.state == "changed")
    inputs.startedWith = inputs.address
    #expect(row(inputs)?.state == "ok")
  }
}

@Suite("health-states") struct HealthStateTests {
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
    #expect(row("daemon") { _ in }?.state == "ok")
    #expect(row("daemon") { $0.daemon = .down("It failed.") }?.sentence == "It failed.")
    #expect(row("daemon") { $0.daemon = .stopped }?.state == "stopped")
    #expect(row("session") { $0.locked = true }?.state == "locked")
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
      ("module.engine", "starting"), ("module.engine", "degraded"), ("disk", "low"),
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

  @Test func textingShowsTheCarefulForm() {
    let row = row("permission.apple.messages") {
      $0.permissions = [namespace(.ok, name: "apple.messages")]
    }
    #expect(row?.sentence == Texting.sentence)
  }

  @Test func theCheckAsksNoPermission() async throws {
    let host = try TestHost()
    host.permissions.states.withLock { $0["apple.calendar"] = .ok }
    let commands = FakeCommands()
    let posture = Posture(
      commands: commands, files: { goodFiles[$0] }, privateFolders: [], programs: [])
    let monitor = { @Sendable () in
      HealthMonitor(
        state: host.state, posture: posture, commands: commands, permissions: host.permissions,
        mac: host.mac, clock: host.clock, version: "1", profile: { nil })
    }
    let first = monitor()
    await first.check()
    #expect(first.inputs().restarted == false)
    #expect(host.state.now.lastGood == ["apple.calendar": "1"])
    #expect(first.postureRows().count == 11)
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
    #expect(rows.count == 10)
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
    try switches.turnOff("apple.calendar")
    #expect(host.state.now.switches.isEmpty)
    #expect(host.prompts.asked.withLock { $0.isEmpty })
    #expect(await lateCode { try await switches.turnOn("system") } == .notFound)
  }

  @Test(arguments: ["cred", Switches.textGrants])
  func someAskForLocalAuthentication(name: String) async throws {
    let host = try TestHost()
    host.prompts.says { false }
    #expect(try await host.service.switches.turnOn(name) == false)
    host.prompts.says { true }
    #expect(try await host.service.switches.turnOn(name))
    #expect(host.prompts.asked.withLock { $0.count } == 2)
    #expect(host.permissions.prompts.withLock { $0 } == 0)
  }
}

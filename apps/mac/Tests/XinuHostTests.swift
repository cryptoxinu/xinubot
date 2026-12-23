import CoreImage
import DaemonHost
import Foundation
import HelperCore
import HelperTestSupport
import Testing

@testable import XinuHost

@Suite("start-gate") struct StartGateTests {
  let ours = FakeCode(signed: [HostConfig.hostPath: testConfig.host])

  @Test func onlyTheSignedAppInApplicationsStarts() {
    let refusal = { (path: String, config: HostConfig?, code: FakeCode) in
      StartGate.refusal(path: path, config: config, code: code)
    }
    #expect(refusal(HostConfig.hostPath, testConfig, ours) == nil)
    #expect(refusal("/Users/a/Applications/Xinu Host.app", testConfig, ours) != nil)
    #expect(refusal(HostConfig.hostPath, nil, ours) != nil)
    #expect(refusal(HostConfig.hostPath, testConfig, FakeCode(signed: [:])) != nil)
    let chatApp = FakeCode(signed: [HostConfig.hostPath: testConfig.client])
    #expect(refusal(HostConfig.hostPath, testConfig, chatApp) != nil)
  }

  @Test func aBuildWithoutATeamIsRefused() {
    // The placeholders of the repository have no team, so no signature can match them.
    #expect(SigningIdentity(team: "", identifier: "test.host").requirement == nil)
    #expect(!SystemCodeCheck().isSigned(Bundle.main.bundlePath, by: testConfig.host))
  }
}

@Suite("bundle") struct BundleTests {
  let contents = Bundle.main.bundleURL.appending(path: "Contents")

  @Test func theLoginItemRunsThisAppAndCarriesTheNamesOfTheBuild() throws {
    let config = try #require(HostConfig(Bundle.main.infoDictionary ?? [:]))
    let file = contents.appending(path: "Library/LaunchAgents/\(HostConfig.agentFile)")
    let job = try #require(NSDictionary(contentsOf: file) as? [String: Any])
    #expect(job["Label"] as? String == config.agentLabel)
    #expect((job["MachServices"] as? [String: Bool])?.keys.sorted() == [config.offerService])
    #expect(job["RunAtLoad"] as? Bool == true)
    // A quit by the owner stays a quit; a fall starts it again.
    #expect(job["KeepAlive"] as? [String: Bool] == ["SuccessfulExit": false])
    let program = try #require(job["BundleProgram"] as? String)
    #expect(Bundle.main.bundleURL.appending(path: program).path == Bundle.main.executablePath)
  }

  @Test func theStopToolIsInsideAndTakesNoArguments() throws {
    let tool = Process()
    tool.executableURL = contents.appending(path: "MacOS/xinu-stop")
    // With an argument it changes nothing, so this is safe on any Mac.
    tool.arguments = ["--help"]
    tool.standardError = FileHandle.nullDevice
    try tool.run()
    tool.waitUntilExit()
    #expect(tool.terminationStatus == 2)
  }
}

@Suite("app") @MainActor struct AppTests {
  /// The whole app from its real parts; only the Keychain, the commands and the data folder are the test's.
  @Test func theAppHoldsBackADaemonThatIsNotOurs() async throws {
    let data = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString)
    defer { try? FileManager.default.removeItem(at: data) }
    var outside = Assembly.Outside(vault: MemoryVault(), storage: MemoryStorage())
    (outside.data, outside.commands, outside.launchd) = (data, NoCommands(), NoLaunchd())
    let assembly = try Assembly(config: testConfig, outside: outside)
    let model = assembly.model
    #expect(assembly.offers != nil)
    await model.core.begin()
    for await now in await model.core.supervisor.conditions() where now != .starting {
      #expect(now == .notOurs)
      break
    }
    await model.refresh()
    #expect(model.rows.contains { $0.weight == .critical })
    // Nothing could be read here, so no step of the setup that depends on it counts as done.
    #expect(model.setup.map(\.id).contains("own_account"))
    #expect(model.setup.first { $0.id == "own_account" }?.isDone == false)
    #expect(model.symbol == "exclamationmark.triangle.fill")
    await model.pause()
    #expect(model.pauseFailed)
    await model.resume()
    #expect(model.fault == "Xinu Bot is not running.")
    #expect(model.available.isEmpty)
    await model.core.end()
  }
}

@Suite("secret-form") @MainActor struct SecretFormTests {
  let vault = MemoryVault()
  let clock = TestClock()

  @Test func aSavedValueLeavesTheWindow() throws {
    let form = SecretForm(clock: clock)
    form.name = "main"
    #expect(form.isComplete)
    form.value = "abc"
    try form.save(to: Secrets(vault: vault))
    #expect(form.value.isEmpty)
    #expect(form.saved == "provider.main")
    #expect(vault.items.withLock { $0.keys.sorted() } == ["provider.main"])
  }

  @Test func aRefusedValueLeavesTheWindowToo() {
    let form = SecretForm(clock: clock)
    form.name = "main"
    form.value = String(repeating: "a", count: Secrets.largest + 1)
    #expect(throws: HelperFailure.self) { try form.save(to: Secrets(vault: vault)) }
    #expect(form.value.isEmpty)
    #expect(form.saved == nil)
  }

  @Test func aForgottenValueIsClearedAfterTwoMinutes() async {
    let form = SecretForm(clock: clock)
    form.value = "a"
    await until { [clock] in clock.waits(SecretForm.life) }
    // More typing does not make it stay longer.
    clock.advance(60)
    form.value = "ab"
    clock.advance(60)
    while !form.value.isEmpty { await Task.yield() }
    #expect(clock.sleepers == 0)
  }

  @Test func namesThatAreNotInTheListAreNotOffered() {
    let form = SecretForm(clock: clock)
    for name in ["", "../x", "a b"] {
      form.name = name
      #expect(!form.isComplete)
    }
    form.kind = .push
    #expect(form.isComplete)
    form.kind = .connector
    form.name = "mail"
    #expect(!form.isComplete)
    form.entry = "one"
    #expect(form.isComplete)
  }
}

@Suite("windows") @MainActor struct WindowTests {
  @Test func theCodeReadsBackAsItsText() throws {
    let text = #"{"v":1,"code":"abc"}"#
    let image = try #require(PairingWindow.picture(text))
    let big = CIImage(cgImage: image).transformed(by: .init(scaleX: 8, y: 8))
    let reader = CIDetector(ofType: CIDetectorTypeQRCode, context: nil)
    let found = reader?.features(in: big).compactMap { ($0 as? CIQRCodeFeature)?.messageString }
    #expect(found == [text])
  }

  @Test func onlyANewDeviceShowsDigits() {
    let phone = NewDevice(.pair(name: "Phone", kind: "phone", digits: "012345"))
    #expect(phone?.spacedDigits == "012 345")
    for question in [OwnerQuestion.resume, .start, .switchOn(namespace: "apple.notes")] {
      #expect(NewDevice(question) == nil)
      #expect(!question.reason.isEmpty)
    }
  }
}

import AppKit
import CoreImage
import DaemonHost
import Foundation
import HelperCore
import HelperTestSupport
import Installations
import Testing
import XinuProtocol

@testable import XinuHost

/// The build writes these names only when it found the pictures.
@Test func theBuiltAppHoldsItsIcon() throws {
  #expect(Bundle.main.infoDictionary?["CFBundleIconName"] as? String == "AppIcon")
  let file = try #require(Bundle.main.url(forResource: "AppIcon", withExtension: "icns"))
  let icon = try #require(NSImage(contentsOf: file))
  #expect(icon.representations.contains { $0.pixelsWide >= 256 })
}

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

  /// The copy of another person's installation: root holds each folder down to it, and the link leads to nowhere else.
  @Test func aCopyOfAReleaseStartsOnlyWhenRootHoldsAllAboveIt() {
    let root = HostPaths.standard.root
    let link = "\(root)/releases/2/current/Xinu Host.app"
    let app = "\(root)/releases/2/1.1.0/Xinu Host.app"
    let folders = [
      root, "\(root)/releases", "\(root)/releases/2", "\(root)/releases/2/1.1.0", app,
    ]
    let good = FileFacts(mode: 0o755, owner: 0)
    let refusal = { (path: String, real: String?, bad: String?) in
      StartGate.refusal(
        path: path, config: testConfig, code: FakeCode(signed: [path: testConfig.host]),
        files: { folders.contains($0) && $0 != bad ? good : FileFacts(mode: 0o755, owner: 503) },
        real: { _ in real })
    }
    #expect(refusal(link, app, nil) == nil && refusal(app, app, nil) == nil)
    for one in folders { #expect(refusal(link, app, one) != nil, "\(one)") }
    let elsewhere = [
      nil, "/Users/a/Xinu Host.app", "\(root)/releases/3/1.1.0/Xinu Host.app",
      "\(root)/releases/2/a/b/Xinu Host.app",
    ]
    for one in elsewhere { #expect(refusal(link, one, nil) != nil) }
    for one in ["\(root)/releases/02/1/Xinu Host.app", "\(root)/releases/2/../Xinu Host.app"] {
      #expect(refusal(one, one, nil) != nil, "\(one)")
    }
  }

  /// A second copy, in a folder that an administrator made for it.
  @Test func aCopyOneFolderDownStartsOnlyWhenRootHoldsIt() {
    let folder = "/Applications/Second"
    let app = "\(folder)/Xinu Host.app"
    let root = FileFacts(mode: 0o755, owner: 0)
    let refusal = { (path: String, files: [String: FileFacts], code: FakeCode?) in
      StartGate.refusal(
        path: path, config: testConfig,
        code: code ?? FakeCode(signed: [path: testConfig.host]), files: { files[$0] })
    }
    #expect(refusal(app, [folder: root, app: root], nil) == nil)
    #expect(refusal(app, [folder: root, app: root], FakeCode(signed: [:])) != nil)
    let bad: [FileFacts?] = [
      nil, .init(mode: 0o755, owner: 503), .init(mode: 0o775, owner: 0, group: 80),
      .init(mode: 0o757, owner: 0), .init(mode: 0o755, owner: 0, hasExtraAccess: true),
      .init(mode: 0o755, owner: 0, isLink: true),
    ]
    for one in bad {
      #expect(refusal(app, [folder: one, app: root].compactMapValues { $0 }, nil) != nil)
      #expect(refusal(app, [folder: root, app: one].compactMapValues { $0 }, nil) != nil)
    }
    for path in [
      "/Applications/a/b/Xinu Host.app", "/Applications/../Xinu Host.app",
      "/Applications/./Xinu Host.app", "/Applications//Xinu Host.app",
      "/Applications/Second/Other.app", "/Users/Second/Xinu Host.app",
    ] {
      let parent = (path as NSString).deletingLastPathComponent
      #expect(refusal(path, [parent: root, path: root], nil) != nil, "\(path)")
    }
  }

  @Test func theChatAppIsTakenFromBesideTheCopyThatRuns() {
    #expect(HostConfig.clientPath(beside: HostConfig.hostPath) == "/Applications/Xinu Bot.app")
    let second = "/Applications/Second/Xinu Host.app"
    #expect(HostConfig.clientPath(beside: second) == "/Applications/Second/Xinu Bot.app")
  }

  @Test func aLinkIsKnownAsOne() throws {
    let link = URL.forTests.appending(path: UUID().uuidString)
    try FileManager.default.createSymbolicLink(atPath: link.path, withDestinationPath: "/usr")
    defer { try? FileManager.default.removeItem(at: link) }
    #expect(fileFacts(link.path)?.isLink == true)
    #expect(fileFacts("/usr")?.isLink == false)
  }

  @Test func aBuildWithoutATeamIsRefused() {
    // The placeholders of the repository have no team, so no signature can match them.
    #expect(SigningIdentity(team: "", identifier: "test.host").requirement == nil)
    #expect(!SystemCodeCheck().isSigned(Bundle.main.bundlePath, by: testConfig.host))
  }
}

@Suite("start-hold") struct StartHoldTests {
  /// The menu says which it is, and no window has to be answered before the start goes on.
  @Test func theMenuSaysHowTheVolumeIs() {
    let states: [DataVolume.State] = [.locked, .missing, .wrong]
    let holds = states.map { StartHold(StartHold.NoVolume(state: $0)) }
    #expect(holds == states.map { .volume($0) } && holds.allSatisfy(\.isQuiet))
    #expect(holds.map(\.sentence) == states.map(\.sentence))
    #expect(Set(holds.map(\.sentence)).count == 3)
  }

  /// R-242, SEC-270: with a wrong record nothing starts, no folder is made, and nobody has to answer a window.
  @Test @MainActor func withoutItsRecordAnInstallationOfAnotherPersonDoesNotBegin() throws {
    let data = URL.forTests.appending(path: UUID().uuidString)
    let storage = MemoryStorage()
    try StateBox(storage: storage).change {
      $0.binding = Binding(generation: 1, volumeUUID: UUID().uuidString)
    }
    var outside = Assembly.Outside(vault: MemoryVault(), storage: storage)
    (outside.data, outside.commands, outside.launchd) = (data, NoCommands(), NoLaunchd())
    outside.host = HostPaths(
      root: data.path + "-host", volumes: data.path + "-home", jobs: "/x", homes: "/y")
    do {
      _ = try Assembly(config: testConfig, outside: outside)
      Issue.record("it began without its record")
    } catch {
      let hold = StartHold(error)
      #expect(hold == .registry(.missing) && hold.isQuiet)
      #expect(hold.sentence.contains("record is missing"))
    }
    #expect(!FileManager.default.fileExists(atPath: data.path))
    #expect(StartHold(StartHold.Resting(why: .stopped(.operator))).isQuiet)
  }

  @Test func aLockedKeychainIsNotADamagedOne() throws {
    #expect(StartHold(HelperFailure(.hostLocked, "no")) == .locked)
    #expect(StartHold(HelperFailure(.toolFailed, "no")) == .other)
    let storage = MemoryStorage()
    try storage.save(Data("no state".utf8))
    do {
      _ = try StateBox(storage: storage)
      Issue.record("a damaged state was opened")
    } catch {
      #expect(StartHold(error) == .damaged)
      #expect(!StartHold(error).sentence.contains("unlocked"))
    }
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
    // Never the background class of macOS, which the daemon would inherit.
    #expect(job["ProcessType"] as? String == "Interactive")
    #expect(job["Nice"] == nil && job["LowPriorityIO"] == nil)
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

  @Test func theToolForFilesIsInsideAndRefusesWhatItDoesNotKnow() throws {
    let tool = Process()
    tool.executableURL = contents.appending(path: "MacOS/xinu-docs")
    tool.arguments = ["--help"]
    try tool.run()
    tool.waitUntilExit()
    #expect(tool.terminationStatus == 2)
  }

  @Test func theMediaToolIsInsideAndRefusesWhatItDoesNotKnow() throws {
    let tool = Process()
    tool.executableURL = contents.appending(path: "MacOS/xinu-media")
    tool.arguments = ["--help"]
    tool.standardInput = FileHandle.nullDevice
    tool.standardOutput = FileHandle.nullDevice
    tool.standardError = FileHandle.nullDevice
    try tool.run()
    tool.waitUntilExit()
    #expect(tool.terminationStatus != 0)
  }
}

@Suite("app") @MainActor struct AppTests {
  @Test func eachQuestionToTheOwnerFinishesItsSentence() {
    let day = Date(timeIntervalSince1970: 0)
    for question in [
      OwnerQuestion.restore(day), .restoreWithout(files: 1, day), .acceptRestore, .keepBackup(day),
      .deleteBackup(day),
    ] {
      // macOS puts "Xinu Host is trying to" before it, and the full stop after it.
      #expect(question.reason.first?.isLowercase == true && question.reason.last != ".")
    }
  }

  /// The whole app from its real parts; only the Keychain, the commands and the data folder are the test's.
  @Test func theAppHoldsBackADaemonThatIsNotOurs() async throws {
    let data = URL.forTests.appending(path: UUID().uuidString)
    defer { try? FileManager.default.removeItem(at: data) }
    var outside = Assembly.Outside(vault: MemoryVault(), storage: MemoryStorage())
    (outside.data, outside.commands, outside.launchd) = (data, NoCommands(), NoLaunchd())
    outside.place = NoPlace()
    let assembly = try Assembly(config: testConfig, outside: outside)
    let model = assembly.model
    // Nothing was looked at yet, so nothing is good and no step is counted.
    #expect(model.headline == "Starting")
    #expect(model.stepsLeft == nil)
    // No window is open in this test, so a failure has to reach the app itself.
    var told: [String] = []
    model.tell = { told.append($0) }
    #expect(assembly.offers != nil)
    await model.core.begin()
    for await now in await model.core.supervisor.conditions() where now != .starting {
      #expect(now == .notOurs)
      break
    }
    await model.refresh()
    #expect(model.rows.contains { $0.weight == .critical })
    // Nothing could be read here, so no step of the setup that depends on it counts as done.
    #expect(model.setup?.first { $0.id == "own_account" }?.state == .open)
    #expect(model.setup?.contains { $0.id == "running" && $0.state == .done } == false)
    #expect(model.headline == "Not started: a part does not match its signature")
    #expect(model.symbol == "exclamationmark.triangle.fill")
    await model.pause()
    // Nothing runs that did not pause, so nothing is said to need a Stop.
    #expect(!model.pauseFailed)
    await model.resume()
    #expect(model.fault == "Xinu Bot is not running.")
    #expect(told.last == "Xinu Bot is not running.")
    // Nothing was read before the window opens.
    #expect(assembly.guide.lines.isEmpty)
    // The vault, the reading of pictures and the work on files are built and have no switch. Of those with a switch the
    // backup and the texts of Messages are built, so there are their rows and those that the app itself needs. Opening
    // reads their states and asks nothing.
    await assembly.guide.open()
    let rows = ["notifications", "login", "backup", "full_disk", "texting"]
    #expect(assembly.guide.lines.map(\.id) == rows)
    for id in ["backup", "texting"] {
      #expect(assembly.guide.lines.first { $0.id == id }?.isOn == false, "\(id)")
    }
    assembly.guide.close()
    #expect(!model.backup.isAsking)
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

  /// A key at the Mac is no yes: the window names the page on the phone where it is given.
  @Test func aKeyOfACompanySaysWhatIsLeft() throws {
    let form = SecretForm(clock: clock)
    form.name = try #require(SecretForm.companies.first).name
    form.value = "abc"
    try form.save(to: Secrets(vault: vault))
    #expect(form.nextStep?.contains("“Sign-ins”") == true)
    #expect(form.nextStep?.contains("iPhone") == true)
    form.name = "company.acc_1"
    form.value = "abc"
    try form.save(to: Secrets(vault: vault))
    #expect(form.nextStep?.contains("iPhone") == false, "its sign-in was made there already")
  }

  @Test func onlyKeysThatASignInHasAreOfferedBesideTheCompanies() throws {
    let secrets = Secrets(vault: vault)
    for name in ["provider.openai", "provider.gateway.acc_1", "mcp.a"] {
      try secrets.put(name, .string("abc"))
    }
    let names = KeyNames([SecretLabel(name: "provider.gateway.acc_1", label: "My gateway")])
    #expect(
      SecretForm.others(try secrets.list(), names)
        == [SecretForm.Company(name: "gateway.acc_1", title: "My gateway")])
    let form = SecretForm(clock: clock)
    form.name = "openai"
    form.kind = .hook
    #expect(form.name.isEmpty)
  }

  /// The name in the Keychain says nothing to the owner, so no row shows it, with a daemon or without.
  @Test func aRowSaysWhatItsKeyIsFor() {
    let day = Date(timeIntervalSince1970: 1_790_000_000)
    let saved = "saved \(day.formatted(date: .abbreviated, time: .omitted))"
    func title(_ name: String, _ said: [SecretLabel] = []) -> String {
      KeyNames(said).title(of: StoredSecret(name: name, changed: day))
    }
    #expect(title("provider.anthropic") == "Claude key")
    #expect(title("provider.openai") == "OpenAI key")
    #expect(title("provider.xai-search") == "xAI search key")
    #expect(title("push.apns") == "Apple push key")
    #expect(title("backup.key") == "Key of the backups")
    #expect(title("backup.incoming") == "Key of a copy that comes back")
    #expect(title("errands.key") == "Key of the web forms")
    #expect(title("hook.garden") == "Door for webhooks from garden")
    let labels = [
      SecretLabel(name: "provider.gateway.acc_1", label: "My gateway"),
      SecretLabel(name: "connector.acc_2", label: "Google, sam@acc.example"),
      SecretLabel(name: "site.acc_3", label: "Library"),
    ]
    #expect(title("provider.gateway.acc_1", labels) == "My gateway")
    #expect(title("connector.acc_2", labels) == "Google, sam@acc.example")
    #expect(title("site.acc_3.password", labels) == "Sign-in at Library")
    // Nobody knows them: their kind and their day are all there is to say.
    #expect(title("provider.gateway.acc_1") == "A key of a model, \(saved)")
    #expect(title("connector.acc_2") == "A key of a connection, \(saved)")
    #expect(title("mcp.acc_4") == "A key of a tool server, \(saved)")
    #expect(title("site.acc_3.password") == "A sign-in at a website, \(saved)")
    #expect(
      KeyNames().title(of: StoredSecret(name: "mcp.a", changed: nil)) == "A key of a tool server")
  }

  /// A name as Apple gives them.
  private func tenOf(_ letter: Character) -> String { String(repeating: letter, count: 10) }

  /// The daemon reads one text with the key and its two names.
  @Test func thePushKeyIsStoredWithItsNames() throws {
    let form = SecretForm(clock: clock)
    form.kind = .push
    (form.keyId, form.teamId) = (tenOf("K"), tenOf("T"))
    try form.save("the text\nof a file", to: Secrets(vault: vault))
    #expect(form.nextStep == nil, "only a model has a sign-in on the phone")
    let stored = try #require(vault.items.withLock { $0["push.apns"] })
    #expect(
      try JSONDecoder().decode([String: String].self, from: stored)
        == ["keyId": tenOf("K"), "teamId": tenOf("T"), "key": "the text\nof a file"])
  }

  @Test func aRefusedValueLeavesTheWindowToo() {
    let form = SecretForm(clock: clock)
    form.name = "main"
    form.value = String(repeating: "a", count: Secrets.largest + 1)
    #expect(throws: HelperFailure.self) { try form.save(to: Secrets(vault: vault)) }
    #expect(form.value.isEmpty)
    #expect(form.saved == nil)
  }

  @Test func aListThatCannotBeReadIsNotAnEmptyOne() throws {
    let secrets = Secrets(vault: vault)
    #expect(StoredList(secrets) == .known([]))
    #expect(StoredList(secrets).note == "Nothing is stored yet.")
    vault.fault.withLock { $0 = .hostLocked }
    #expect(StoredList(secrets) == .locked)
    vault.fault.withLock { $0 = .toolFailed }
    #expect(StoredList(secrets) == .failed)
    #expect(StoredList(secrets).note?.contains("could not be read") == true)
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
    #expect(!form.isComplete)
    (form.keyId, form.teamId) = (tenOf("K"), "short")
    #expect(!form.isComplete)
    form.teamId = tenOf("T")
    #expect(form.isComplete)
    form.kind = .connector
    #expect(!form.isComplete, "no connection was chosen")
    form.name = "acc_2"
    #expect(form.isComplete)
  }

  /// Nobody can know the inner name of a connection, so it is chosen by the words that the app has for it.
  @Test func aConnectionIsChosenByItsWords() throws {
    let names = KeyNames([
      SecretLabel(name: "provider.gateway.acc_1", label: "My gateway"),
      SecretLabel(name: "connector.acc_3", label: "Tasks"),
      SecretLabel(name: "connector.acc_2", label: "Google, sam@acc.example"),
    ])
    #expect(names.connections.map(\.title) == ["Google, sam@acc.example", "Tasks"])
    #expect(SecretForm.missing(names) == nil)
    let form = SecretForm(clock: clock)
    form.kind = .connector
    form.name = try #require(names.connections.last).name
    try form.save("abc", to: Secrets(vault: vault))
    #expect(form.saved == "connector.acc_3")
    let stored = try #require(vault.items.withLock { $0["connector.acc_3"] })
    let bundle = try JSONDecoder().decode([String: [String: String]].self, from: stored)
    #expect(bundle["entered"] == ["key": "abc"], "the daemon looks for it under this name")
  }

  /// An empty list says where a connection comes from, and one that could not be read does not say that there is none.
  @Test func withoutAConnectionTheWindowSaysWhereItStands() {
    #expect(SecretForm.missing(KeyNames([]))?.contains("under “Connections”") == true)
    #expect(SecretForm.missing(KeyNames())?.contains("cannot be read now") == true)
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

  @Test func withoutACodeTheWindowSaysWhatWasInTheWay() {
    let failure = HelperFailure(.conflict, "This Mac looks for a relay.")
    #expect(PairingWindow.words(failure) == "This Mac looks for a relay.")
    #expect(PairingWindow.words(HelperFailure(.hostLocked, "x")) == "The Mac was locked.")
    #expect(
      PairingWindow.words(HelperFailure(.timeout, "nobody answered in time"))
        == "Xinu Bot could not make a code: nobody answered in time.")
    #expect(PairingWindow.words(CancellationError()) == "Xinu Bot could not make a code.")
    #expect(PairingWindow.words(HelperFailure.signingKeyUnreadable).contains("A new key helps"))
  }

  /// The window itself: the no of the phone reaches it as the end of its task.
  @Test @MainActor func theWindowForANewDeviceClosesWithItsQuestion() async throws {
    let question = OwnerQuestion.pair(
      name: "A phone", kind: "phone", digits: "123456", canApprove: true)
    let title = try #require(NewDevice(question)).title
    func isOpen() -> Bool {
      NSApplication.shared.windows.contains { $0.title == title && $0.isVisible }
    }
    let asked = Task { try await OwnerWindow().confirm(question) }
    for _ in 0..<1000 where !isOpen() { try await Task.sleep(for: .milliseconds(10)) }
    #expect(isOpen())
    asked.cancel()
    await #expect(throws: CancellationError.self) { try await asked.value }
    #expect(!isOpen())
  }

  @Test func onlyANewDeviceShowsDigits() {
    let phone = { (canApprove: Bool) in
      NewDevice(.pair(name: "Phone", kind: "phone", digits: "012345", canApprove: canApprove))
    }
    #expect(phone(true)?.spacedDigits == "012 345")
    // A phone that brought no key for it is not said to approve anything.
    #expect(phone(true)?.kind.contains("It may approve") == true)
    #expect(phone(false)?.kind.contains("It cannot approve") == true)
    for question in [OwnerQuestion.resume, .start, .switchOn(namespace: "apple.calendar")] {
      #expect(NewDevice(question) == nil)
      #expect(!question.reason.isEmpty)
    }
  }
}

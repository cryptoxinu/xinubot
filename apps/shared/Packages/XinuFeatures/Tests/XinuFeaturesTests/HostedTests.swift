import Foundation
import Testing
import XinuProtocol
import XinuSigning

@testable import XinuCards
@testable import XinuFeatures
@testable import XinuSync

/// A bot on the computer of another person (L70): the recovery key, the copy, leaving and a new version.
@MainActor @Suite("hosted.page") struct HostedTests {
  /// What the models under test did, in their order.
  @MainActor private final class Seen {
    var handed: [KeyBundle] = []
    var log: [String] = []
    /// What the backup says each time that it is asked.
    var states: [String] = []
  }

  @Test(
    "recovery.on_phone: the key is shown, asked for in part, and only what follows from it is handed over"
  )
  func theKeyIsAskedForAgain() async throws {
    let seen = Seen()
    let model = RecoveryModel { seen.handed.append($0) }
    model.make()
    let key = try #require(model.key)
    model.isWritten()
    guard case .asked(let groups) = model.step else {
      Issue.record("it asks for nothing")
      return
    }
    #expect(Set(groups).count == 3 && groups == groups.sorted())
    model.answers = ["0000", "0000", "0000"]
    await model.check()
    #expect(seen.handed.isEmpty && model.problem != nil)
    model.answers = groups.map { key.groups[$0].lowercased() }
    await model.check()
    #expect(model.step == .kept && model.key == nil)
    #expect(try seen.handed == [key.derive()])
  }

  @Test func aKeyThatWasNotTakenStaysOnThePage() async throws {
    struct Away: Error {}
    let model = RecoveryModel { _ in throw Away() }
    model.make()
    let key = try #require(model.key)
    model.isWritten()
    guard case .asked(let groups) = model.step else { return }
    model.answers = groups.map { key.groups[$0] }
    await model.check()
    #expect(model.key == key && model.problem != nil)
    model.showAgain()
    #expect(model.step == .shown)
    model.forget()
    #expect(model.key == nil && model.step == .start)
  }

  private struct Now: Clock {
    typealias Duration = Swift.Duration
    var now: ContinuousClock.Instant { ContinuousClock.now }
    var minimumResolution: Swift.Duration { .zero }
    func sleep(until deadline: ContinuousClock.Instant, tolerance: Swift.Duration?) async throws {
      await Task.yield()
    }
  }
  private func status(_ state: String) -> BackupStatus {
    BackupStatus(state: state, sets: [], destination: "", ledger: "ok")
  }

  @Test("copy.carried: a last backup, each file, and only then the word that there is a copy")
  func theCopyIsWholeBeforeItCounts() async {
    let seen = Seen()
    seen.states = ["ok", "running", "ok"]
    let files = ["ledger.age", "sets/a.age"].map { RelayFile(name: $0, size: 1, sha256: "") }
    let model = CopyModel(
      .init(
        status: { status(seen.states.isEmpty ? "ok" : seen.states.removeFirst()) },
        begin: { seen.log.append("begin") }, files: { RelayAnswer(set: "a", files: files) },
        carry: { file, folder in
          #expect(folder.lastPathComponent == CopyModel.folder)
          seen.log.append(file.name)
        }, carried: { set, count in seen.log.append("\(set) \(count)") }), clock: Now())
    await model.take(into: FileManager.default.temporaryDirectory)
    #expect(seen.log == ["begin", "ledger.age", "sets/a.age", "a 2"])
    #expect(model.set == "a" && model.problem == nil)
  }

  @Test(arguments: ["failed", "not_configured", "destination_missing"])
  func withoutAGoodBackupThereIsNoCopy(state: String) async {
    let seen = Seen()
    let model = CopyModel(
      .init(
        status: { status(state) }, begin: { seen.log.append("begin") },
        files: { RelayAnswer(files: []) }, carry: { _, _ in }, carried: { _, _ in Issue.record("") }
      ), clock: Now())
    await model.take(into: FileManager.default.temporaryDirectory)
    #expect(
      seen.log == ["begin"] && model.set == nil && model.step == .idle && model.problem != nil)
  }

  @Test("retire.signed: the sheet says what goes and that nothing brings it back")
  func theSheetOfLeaving() {
    let body = { (choice: OwnerRetire.Choice, set: String?) in
      OwnerBody.retire(
        OwnerRetire(expiresAt: 0, epoch: 0, deviceId: "", nonce: "", choice: choice, set: set))
    }
    #expect(OwnerWords.isForGood(body(.discard, nil)))
    #expect(OwnerWords.title(body(.copy, "a")).contains("with your copy"))
    #expect(OwnerWords.title(body(.discard, nil)).contains("without a copy"))
    #expect(
      OwnerWords.warning(body(.discard, nil), now: .now)?.contains("does not start again") == true)
    #expect(HostedWords.leaving("Robin", hasCopy: false).contains("Take a copy first"))
    #expect(!HostedWords.leaving("Robin", hasCopy: true).contains("Take a copy first"))
  }

  @Test("hosted.words: nobody is sent to a Mac that is not theirs, and who can help is named")
  func nobodyIsSentToAMac() throws {
    let links: [LinkState] = [
      .connecting, .unreachable, .notListed, .hostSilent(.now), .daemonDown, .notVerified,
      .tooOld(.app), .tooOld(.daemon), .updateWaits, .clock(90),
    ]
    var said = try links.flatMap {
      let words = try #require(LinkWords.hosted($0, by: "Robin"))
      return ["\(words.title)", "\(words.words)"]
    }
    let down = try #require(LinkWords.hosted(.daemonDown, by: "Robin"))
    #expect("\(down.words)".contains("Robin"))
    for name in SetupRow.Name.known {
      for state in [SetupRow.State.next, .done] {
        said.append(SetUpWords(SetupRow(name: name, state: state), host: "Robin").title)
      }
    }
    for name in ["host", "disk", "volume", "posture.sip", "permission.mail", "core-shell"] {
      let line = HealthLine(HealthComponent(component: name, state: "degraded"), host: "Robin")
      said += [line.title, line.line ?? ""]
    }
    for one in said { #expect(!one.contains("your Mac") && !one.contains("Your Mac"), "\(one)") }
  }

  @Test(
    "ready.after_signature: the person agrees, the other one installs, and there is no way back here"
  )
  func aVersionThere() {
    let offer = UpdateOffer(version: "1.1.0", commit: "c", digest: "d", notes: "")
    var status = UpdateStatus(
      current: UpdateCurrent(version: "1.0.0", commit: ""), available: offer,
      previous: UpdatePrevious(version: "0.9.0", until: 2), ways: .noUpdater)
    let look = { (ready: InstallationReady?) in
      UpdateLook.now(status, .live, releases: nil, isPhone: true).hosted(by: "Robin", status, ready)
    }
    let first = look(nil)
    #expect(first.step == .install(offer) && first.later == nil && first.other == nil)
    #expect(first.text?.contains("Robin puts") == true)
    let saving = look(InstallationReady(version: "1.1.0", state: .saving))
    #expect(saving.isBusy && saving.step == nil)
    #expect(look(InstallationReady(version: "1.1.0", state: .ready)).step == nil)
    let failed = look(InstallationReady(version: "1.1.0", state: .failed, reason: "disk_low"))
    #expect(failed.step == .install(offer) && failed.text?.contains("no room") == true)
    #expect(look(InstallationReady(version: "1.0.5", state: .ready)).step == .install(offer))
    status.available = nil
    #expect(look(nil).step == nil && look(nil).other == nil)
  }

  @Test("join.role_shown: whose bot it is stands beside the digits")
  func theRole() {
    #expect(PairingScreen.role("Robin") == "A bot that Robin hosts for you")
    #expect(PairingScreen.role(nil) == "Your own bot")
  }
}

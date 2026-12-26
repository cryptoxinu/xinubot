import Foundation
import Testing
import XinuCards
import XinuCardsTesting
import XinuDemo
import XinuProtocol
import XinuSync

@testable import XinuFeatures

/// What the owner reads after their Mac came back from a backup, and the way on from there (R-564).
@MainActor @Suite struct PutBackTests {
  private static let now = Date(timeIntervalSince1970: 1_800_000_000)
  private let restored = Samples(now: Self.now).restored()

  private func opened() async throws -> (demo: Demo, workspace: Workspace, stage: Stage) {
    let (demo, workspace) = try await open(.scene("back"))
    return (demo, workspace, Stage(host: workspace, catalog: Catalog(registrations)))
  }

  // MARK: Words

  @Test func theTimeOfTheBackupAndWhatIsGone() {
    #expect(
      PutBackWords.asItWas(restored.setAt, now: Self.now)
        == "Everything is as it was \(Words.at(Date(millis: restored.setAt), now: Self.now)).")
    #expect(PutBackWords.gap(7) == "7 entries of the log came after that and are gone.")
    #expect(PutBackWords.gap(1) == "1 entry of the log came after that and is gone.")
    // Nobody is told that nothing is gone when this device cannot know it.
    #expect(PutBackWords.gap(nil).contains("cannot tell"))
    #expect(PutBackWords.gap(0) != PutBackWords.gap(nil))
  }

  /// R-542, point 20: nothing is lost by it, and nothing is asked.
  @Test func theWayBackOfAnUpdateIsNoBackup() {
    #expect(!PutBackWords.after(.rollback, lost: 7).contains("gone"))
    #expect(PutBackWords.after(.restore, lost: 7) == PutBackWords.gap(7))
    for words in [PutBackWords.title(.rollback), PutBackWords.cardTitle(.rollback)] {
      #expect(!words.contains("backup"))
    }
  }

  /// Work goes on from this page alone, so it names what cannot be made good later.
  @Test func whatMayHaveGoneOutAndWhatIsMissingComesFirst() {
    #expect(!PutBackWords.waits.contains("Nothing was sent"))
    let rows = PutBackWords.firstRows(restored)
    #expect(
      rows.map(\.title) == ["1 message may have gone out", "2 files did not come back"])
    #expect(rows[0].line == "Look before you send it again")
    var whole = restored
    (whole.unconfirmed, whole.lost) = (0, 0)
    #expect(PutBackWords.firstRows(whole).isEmpty)
    (whole.unconfirmed, whole.lost) = (3, 1)
    #expect(
      PutBackWords.firstRows(whole).map(\.title) == [
        "3 messages may have gone out", "1 file did not come back",
      ])
  }

  @Test func whatWaitsIsSaidInPlainWords() {
    #expect(
      PutBackWords.accountRows(restored.signIn).map(\.title) == [
        "Post at example.org", "Family calendar",
      ])
    #expect(
      PutBackWords.grantRows(restored.grants).map(\.line) == [
        "Poppy, to mara@example.org, from sam@example.org"
      ])
    let automations = PutBackWords.automationRows(restored.automations)
    #expect(automations.map(\.title) == ["Monthly Report", "Morning News"])
    #expect(automations.map(\.line) == ["Of Ledger. It was stopped before, too", "Of Poppy"])
    let settings = PutBackWords.settingRows(restored.settings)
    #expect(
      settings.map(\.title) == ["Limit for a day", "Limit for a month", "What Poppy may do"],
      "two settings of one bot are one thing to look at")
    #expect(settings[0].line?.contains("5.00") == true)
    let all = (automations + settings).flatMap { [$0.title, $0.line ?? ""] }
    let forbidden = /\b(grants?|runs?|tokens?|tools?\.allow|epoch|provider_entry)\b/.ignoresCase()
    for words in all { #expect(words.firstMatch(of: forbidden) == nil, "“\(words)”") }
  }

  /// The Mac changed nothing for these, so the owner reads which they are.
  @Test func whatTheMacCouldNotCheckIsNamed() async throws {
    let day = Date(timeIntervalSince1970: 1_798_083_000)
    let proof = Proof(keyId: "k", sig: "s")
    let deleted = "tmb_01MAK1JDP0" + String(repeating: "0", count: 16)
    let entries = [
      ClientEntry(kind: .purge, id: deleted, refs: ["msg_1"], proof: proof),
      ClientEntry(kind: .device, id: "dev_1", refs: ["key_1"], proof: proof),
      ClientEntry(kind: .key, id: "key_2", refs: ["dev_2"], proof: proof),
    ]
    #expect(PutBackWords.madeAt("dev_1") == nil)
    let at = try #require(PutBackWords.madeAt(deleted))
    let rows = PutBackWords.uncheckedRows(entries, now: Self.now)
    #expect(rows.map(\.id) == entries.map(\.id))
    #expect(rows[0].line == "Deleted \(Words.at(at, now: Self.now))")
    #expect(Calendar.current.isDate(at, inSameDayAs: day))
    #expect(rows[1].line == nil && rows[2].line == nil)

    let host = HarnessHost()
    host.restored = restored
    host.unchecked = entries
    let model = PutBackModel(stage: Stage(host: host, catalog: Catalog(registrations)))
    await model.read()
    #expect(model.unchecked.map(\.id) == entries.map(\.id))
    host.unchecked = []
    await model.read()
    #expect(model.unchecked.isEmpty)
  }

  @Test func theCardSaysWhatIsLeft() {
    #expect(PutBackWords.card(restored) == "Your bots wait for you")
    var later = restored
    later.paused = false
    #expect(PutBackWords.card(later) == "8 things wait", "as many as the page has rows")
  }

  // MARK: The way on

  @Test func goOnSaysThatItWasReadAndThenAsksForTheSignature() async throws {
    let (demo, workspace, stage) = try await opened()
    PutBackSurface.open(stage)
    let model = PutBackModel(stage: stage)
    await model.read()
    #expect(model.restore?.seen == false && model.lost == 7)
    await model.goOn()
    #expect(model.problem == nil && stage.surface == nil)
    #expect(await demo.daemon.restored?.seen == true)
    #expect(await demo.daemon.restored?.paused == true, "it is not signed yet")
    let item = try #require(stage.signing)
    var wasSent = false
    let sheet = SigningModel(
      item, workspace: workspace, close: stage.endSigning, readRestore: { wasSent = true })
    await sheet.load()
    sheet.end(of: sheet.reading, isVisible: true)
    await sheet.sign()
    #expect(sheet.problem == nil && !wasSent)
    #expect(await demo.daemon.restored?.paused == false)
  }

  /// The page stays open beside the list of bots on a Mac. The link is live before and after both of them.
  @Test func anOpenPageHearsOfAResumeAndOfAPause() async throws {
    let (_, workspace, stage) = try await opened()
    let model = PutBackModel(stage: stage)
    let following = Task { await model.follow() }
    defer { following.cancel() }
    try await eventually("it was read") { model.restore?.paused == true }
    await model.goOn()
    let sheet = SigningModel(
      try #require(stage.signing), workspace: workspace, close: stage.endSigning)
    await sheet.load()
    sheet.end(of: sheet.reading, isVisible: true)
    await sheet.sign()
    #expect(sheet.problem == nil)
    try await eventually("it says that the bots work") { model.restore?.paused == false }
    try await workspace.pause()
    try await eventually("it says that the bots wait") { model.restore?.paused == true }
  }

  @Test func aResumeFromElsewhereLeadsToThePage() async throws {
    let (demo, workspace, stage) = try await opened()
    await stage.perform(
      .sign(.owner(.resume(OwnerResume(expiresAt: 0, epoch: 0, deviceId: "", nonce: "")))),
      card: nil)
    let sheet = SigningModel(
      try #require(stage.signing), workspace: workspace, close: stage.endSigning,
      readRestore: { PutBackSurface.open(stage) })
    await sheet.load()
    sheet.end(of: sheet.reading, isVisible: true)
    await sheet.sign()
    #expect(stage.signing == nil && stage.surface?.surface == PutBackSurface.id)
    #expect(await demo.daemon.restored?.paused == true)
  }

  /// The Mac was restored once more while the page was open. That one is read first.
  @Test func anotherRestoreMeanwhileIsReadFirst() async throws {
    let (demo, _, stage) = try await opened()
    let model = PutBackModel(stage: stage)
    await model.read()
    await demo.daemon.cameBack(Samples().restored(3))
    await model.goOn()
    #expect(model.problem != nil && stage.signing == nil)
    #expect(model.restore?.id == 3)
    #expect(await demo.daemon.restored?.seen == false)
    await model.goOn()
    #expect(model.problem == nil && stage.signing != nil)
  }

  // MARK: It opens by itself

  @Test func itOpensByItselfUntilItWasRead() async {
    let host = HarnessHost()
    let stage = Stage(host: host, catalog: Catalog(registrations))
    await PutBackSurface.openIfUnread(stage)
    #expect(stage.surface == nil, "this Mac never was restored")
    host.restored = restored
    await PutBackSurface.openIfUnread(stage)
    #expect(stage.surface?.surface == PutBackSurface.id)
    stage.surface = nil
    host.restored?.seen = true
    await PutBackSurface.openIfUnread(stage)
    #expect(stage.surface == nil)
  }

  @Test func anAnswerThatIsLostIsAskedForAgain() async {
    let host = HarnessHost()
    host.restored = restored
    let stage = Stage(host: host, catalog: Catalog(registrations))
    let waits = [Duration](repeating: .milliseconds(1), count: 2)
    host.losesRestore = 2
    await PutBackSurface.openIfUnread(stage, waits: waits)
    #expect(stage.surface?.surface == PutBackSurface.id)
    // It ends, as the card on "You" is there still.
    stage.surface = nil
    host.losesRestore = 4
    await PutBackSurface.openIfUnread(stage, waits: waits)
    #expect(stage.surface == nil && host.losesRestore == 1)
    // On the page itself the owner asks again.
    let model = PutBackModel(stage: stage)
    await model.read()
    #expect(model.restore == nil && model.problem != nil)
    await model.read()
    #expect(model.restore == restored && model.problem == nil)
  }

  @Test func itTakesThePlaceOfNothing() async {
    let host = HarnessHost()
    host.restored = restored
    let stage = Stage(host: host, catalog: Catalog(registrations))
    let other = SurfaceRoute(surface: ConnectionsSurface.id)
    stage.surface = other
    await PutBackSurface.openIfUnread(stage)
    #expect(stage.surface == other)
  }
}

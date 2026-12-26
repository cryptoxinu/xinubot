import Foundation
import SwiftUI
import Testing
import XinuCardsTesting
import XinuProtocol
import XinuSync

@testable import XinuCards
@testable import XinuFeatures

/// Every module on short, long, empty and hostile bodies (lane L09a, gate). One test for each kind, so that they run
/// side by side and a failure names its kind.
@MainActor @Suite struct CardModules {
  private let samples = Samples()

  private func check<M: CardModule>(_ module: M.Type) -> [String] {
    let fixtures = samples.fixtures(M.kind)
    return fixtures.count < 3 ? ["too few fixtures"] : CardHarness.run(module, fixtures: fixtures)
  }

  @Test func text() { #expect(check(TextModule.self) == []) }
  @Test func question() { #expect(check(QuestionModule.self) == []) }
  @Test func draft() { #expect(check(DraftModule.self) == []) }
  @Test func approval() { #expect(check(ApprovalModule.self) == []) }
  @Test func file() { #expect(check(FileModule.self) == []) }
  @Test func progress() { #expect(check(ProgressModule.self) == []) }
  @Test func table() { #expect(check(TableModule.self) == []) }
  @Test func trip() { #expect(check(TripModule.self) == []) }
  @Test func view() { #expect(check(ViewModule.self) == []) }
  @Test func challenge() { #expect(check(ChallengeModule.self) == []) }
  @Test func signIn() { #expect(check(SignInModule.self) == []) }
  @Test func proposal() { #expect(check(ProposalModule.self) == []) }
  @Test func grantRenewal() { #expect(check(GrantRenewalModule.self) == []) }
  @Test func modelPicker() { #expect(check(PickerModule.self) == []) }
  @Test func house() { #expect(check(HouseModule.self) == []) }
  @Test func notice() { #expect(check(NoticeModule.self) == []) }
  @Test func mandate() { #expect(check(MandateModule.self) == []) }
  @Test func reminder() { #expect(check(ReminderModule.self) == []) }
  @Test func files() { #expect(check(FilesModule.self) == []) }

  @Test func aKindFromTheFutureGetsTheFallback() {
    let body = CardRecord.Body.unknown("hologram", .object(["title": .string("Approve")]))
    let words = [nil, "Three trains to Bergen", Samples.longText, Samples.trickText]
    let fixtures = words.enumerated().map { place, words in
      CardHarness.Fixture(
        "unknown \(place)", samples.card(body, fallback: words), isUnreadable: true)
    }
    #expect(
      CardHarness.check(Catalog(registrations), fixtures: fixtures, kind: .unknown("hologram"))
        == [])
  }

  @Test func onlyTheEngineAsksForASignature() {
    let catalog = Catalog(registrations)
    let real = samples.card(samples.approval())
    #expect(catalog.actions(real, CardStatus()).isEmpty == false)
    for kind in [
      CardKind.approval, .grantRenewal, .draft, .challenge, .signIn, .proposal, .notice, .mandate,
      .reminder, .modelPicker,
    ] {
      let body = samples.fixtures(kind)[0].card.body
      #expect(catalog.actions(samples.card(body, by: .bot), CardStatus()).isEmpty, "\(kind)")
    }
  }
}

@MainActor @Suite struct CardActions {
  private let samples = Samples()
  private let catalog = Catalog(registrations)

  private func ids(_ body: CardRecord.Body, _ status: CardStatus = CardStatus()) -> [String] {
    catalog.actions(samples.card(body), status).map(\.id)
  }

  @Test func aDraftHasNoSendYet() {
    #expect(ids(Samples.draft()) == ["edit", "discard"])
    #expect(ids(Samples.draft(state: .expired), CardStatus(state: .expired)) == ["reopen"])
    #expect(ids(Samples.draft(state: .sending)) == [])
  }

  /// What moves something in a room goes at once or not at all, and undoing it ends with its time.
  @Test func aCardOfTheHouseActsAtOnceOrNotAtAll() {
    let now = Date.now.millis
    #expect(ids(Samples.house(until: now + 60_000)) == ["undo"])
    #expect(ids(Samples.house(until: now - 1)) == [])
    #expect(ids(Samples.house(until: 0, ask: Samples.askDo)) == ["no", "do"])
    let which = [Samples.housePart(3), Samples.housePart(4)].map { "pick.\($0)" }
    #expect(ids(Samples.house(until: 0, ask: Samples.askWhich)) == which)
    for ask in [nil, Samples.askDo, Samples.askWhich] {
      let card = samples.card(Samples.house(until: now + 60_000, ask: ask))
      for action in catalog.actions(card, CardStatus()) {
        guard case .atHome = action.effect else {
          Issue.record("\(action.id) may be done later")
          continue
        }
      }
    }
    #expect(Words.problem(HouseError.notSent) == "Not sent: no way to the server.")
    #expect(Words.problem(HouseError.noWord) == "Not known whether it was done.")
    #expect(!Words.problem(NoWord()).contains("Nothing was done"))
    #expect(Words.problem(TransportError.hostSilent).contains("Nothing was done"))
    let line = HouseModule.split("Turned off 3 things. Left on: Hall light.")
    #expect(line.lead == "Turned off 3 things.")
    #expect(line.rest == "Left on: Hall light.")
  }

  @Test func anExpiredApprovalCanBeAskedAgainForADay() {
    let status = CardStatus(state: .expired)
    #expect(ids(samples.approval(expiresIn: -60), status) == ["ask_again"])
    #expect(ids(samples.approval(expiresIn: -60 * 25), status) == [])
  }

  /// A sign-in of a model is repaired where the owner is, in its own sheet, and nobody is sent to the Mac.
  @Test func aLostModelSignInOpensItsSheet() async {
    let card = samples.card(.signIn(SignInCard(accountId: "acc_plan", reason: "expired")))
    let actions = catalog.actions(card, CardStatus())
    #expect(actions.map(\.id) == ["sign_in", "give_up"])
    let stage = Stage(host: HarnessHost(), catalog: catalog)
    await stage.perform(actions[0].effect, card: card)
    #expect(stage.surface == SignInsSurface.route(to: "acc_plan"))
    // A connection has its own way.
    let named = catalog.actions(samples.card(Samples.lostConnection), CardStatus())
    #expect(Set(named.map(\.id)) == ["sign_in", "give_up"] && named.count == 2)
  }

  @Test func aNewDeviceCanBeDenied() {
    let body = Samples.notice(
      "A device was added.", code: "device_enrolled", [.ack, .notMe])
    #expect(ids(body) == ["ack", "not_me"])
    #expect(ids(Samples.notice("", code: "x", [NoticeAction(rawValue: "later")])) == [])
  }

  /// An OK that the daemon would refuse is grey and says why. "This was not me" is always taken.
  @Test func anOKThatWouldBeRefusedIsGrey() throws {
    let body = Samples.notice("A device was added.", code: "device_enrolled", [.ack, .notMe])
    let actions = catalog.actions(samples.card(body), CardStatus())
    let ok = try #require(actions.first { $0.id == "ack" }).effect
    let no = try #require(actions.first { $0.id == "not_me" }).effect
    let status = CardStatus(noOK: "Say on another one that this was you")
    #expect(Words.disabled(ok, status) == "Say on another one that this was you")
    #expect(Words.disabled(no, status) == nil && Words.disabled(ok, CardStatus()) == nil)
    #expect(Words.disabled(ok, CardStatus(noOK: "Say\u{202E} so")) == "Say this on another device")
  }

  @Test func undoOfFilesStaysAfterTheOK() {
    let changed = Samples.notice(
      "Changed plan.md.", code: "files_changed", [.undo, .undoAll, .ack])
    #expect(ids(changed) == ["undo", "undo_all", "ack"])
    #expect(ids(changed, CardStatus(state: .resolved)) == ["undo", "undo_all"])
    #expect(ids(changed, CardStatus(state: .expired)) == [])
    let other = Samples.notice("A plan was changed.", code: "x", [.undo, .ack])
    #expect(ids(other, CardStatus(state: .resolved)) == [])
  }

  /// "3 connections need you." leads to them, and is not only answered.
  @Test func aNoticeOfConnectionsOpensThePage() async {
    for code in ["connections_need_you", "connection_moved"] {
      let card = samples.card(Samples.notice("3 connections need you.", code: code, [.open, .ack]))
      let actions = catalog.actions(card, CardStatus())
      #expect(actions.map(\.id) == ["open", "ack"])
      #expect(actions.map(\.style) == [.main, .plain])
      let stage = Stage(host: HarnessHost(), catalog: catalog)
      await stage.perform(actions[0].effect, card: card)
      #expect(stage.surface?.surface == "connections")
    }
    let other = Samples.notice("Look at this.", code: "x", [.open])
    let action = catalog.actions(samples.card(other), CardStatus()).first
    guard case .answer? = action?.effect else {
      Issue.record("another notice leads to Connections")
      return
    }
  }

  /// The one tap of an offer leads to the sheet of that service, with the space that was asked for.
  @Test func anOfferOpensTheSheetOfItsService() async {
    let card = samples.card(
      Samples.connectOffer(["service": .string("google"), "space": .string("work")]))
    let actions = catalog.actions(card, CardStatus())
    #expect(actions.map(\.id) == ["open"])
    #expect(actions.map(\.style) == [.main])
    let stage = Stage(host: HarnessHost(), catalog: catalog)
    await stage.perform(actions[0].effect, card: card)
    #expect(stage.surface?.surface == "connections")
    #expect(stage.surface?.parameters == ["service": "google", "space": "work"])
    // Once it is connected, or a day has gone by, there is nothing left to tap.
    #expect(catalog.actions(card, CardStatus(state: .resolved)).isEmpty)
    #expect(catalog.actions(card, CardStatus(state: .expired)).isEmpty)
  }

  /// A newer daemon may lead somewhere that this app has not got. It says so instead of a button that does nothing.
  @Test func aPlaceThatThisAppDoesNotKnowHasNoButton() {
    let place = NoticePlace(place: .unknown("somewhere_new"))
    let new = NoticeCard(code: "x", text: "Look at this.", actions: [.open, .ack], opens: place)
    #expect(ids(.notice(new)) == ["ack"])
    #expect(NoticeModule.isUnknown(new))
    #expect(ids(Samples.connectOffer([:])) == [])
    #expect(!NoticeModule.isUnknown(NoticeCard(code: "x", text: "", actions: [.open])))
  }

  @Test func aWordThatWaitsCanBeAnsweredNow() {
    let waits = Samples.notice("Your message waits.", code: "word_waits", [.answerNow])
    #expect(ids(waits) == ["answer_now"])
    #expect(ids(waits, CardStatus(state: .resolved)) == [])
  }

  @Test func workThatWasMissedCanBeRunNow() {
    let missed = Samples.notice("It did not run.", code: "automation_missed", [.runNow, .ack])
    let actions = catalog.actions(samples.card(missed), CardStatus())
    #expect(actions.map(\.id) == ["run_now", "ack"])
    #expect(actions.map(\.style) == [.main, .plain])
  }

  @Test func aSheetIsFollowedAndLetGoByItsButtons() {
    let filled = Samples.notice("7 rows.", code: "tracker_filled", [.undo, .follow, .ack])
    #expect(ids(filled) == ["undo", "follow", "ack"])
    let held = Samples.notice("Not for now.", code: "sheet_held", [.useNow, .unfollow])
    #expect(ids(held) == ["use_now", "unfollow"])
  }

  @Test func aLostFileSaysSoAndNothingMore() {
    let blob = String(repeating: "a", count: 64)
    let there = AttachmentBlock(blob: blob, name: "plan.pdf", mediaType: "application/pdf", size: 9)
    #expect(!ShownFile(there).isLost)
    var lost = there
    lost.lost = true
    #expect(ShownFile(lost).facts == "This file was lost")
    #expect(ShownFile(lost).name == "plan.pdf")
    #expect(ShownFile(FileCard(blob: blob, name: "plan.pdf", lost: true)).isLost)
  }

  #if os(macOS)
    /// The bot sends the file anew and the card stays where it is: the old picture may not stand over the new name.
    @Test func aChangedFileIsDrawnAnew() async throws {
      let host = HarnessHost()
      let stage = Stage(host: host, catalog: Catalog(registrations))
      func file(_ name: String, _ colour: CGColor) throws -> AttachmentBlock {
        let blob = String(repeating: name, count: 64)
        host.blobs[blob] = try Self.png(colour)
        return AttachmentBlock(
          blob: blob, name: "plan.png", mediaType: "image/png", size: 9)
      }
      let red = try file("a", CGColor(srgbRed: 1, green: 0, blue: 0, alpha: 1))
      let blue = try file("b", CGColor(srgbRed: 0, green: 0, blue: 1, alpha: 1))
      let view = NSHostingView(
        rootView: PictureStrip(files: [ShownFile(red)], stage: stage))
      let window = NSWindow(
        contentRect: NSRect(x: -9000, y: -9000, width: 300, height: 300),
        styleMask: [.borderless], backing: .buffered, defer: false)
      window.isReleasedWhenClosed = false
      window.contentView = view
      window.orderFrontRegardless()
      defer { window.close() }
      func middle() throws -> NSColor? {
        view.layoutSubtreeIfNeeded()
        let picture = try #require(view.bitmapImageRepForCachingDisplay(in: view.bounds))
        view.cacheDisplay(in: view.bounds, to: picture)
        return picture.colorAt(x: picture.pixelsWide / 2, y: picture.pixelsHigh / 2)?
          .usingColorSpace(.sRGB)
      }
      try await eventually("the first is drawn") {
        try (middle()?.redComponent ?? 0) > 0.8
          && (middle()?.blueComponent ?? 1) < 0.3
      }
      view.rootView = PictureStrip(files: [ShownFile(blue)], stage: stage)
      try await eventually("the second is drawn") {
        try (middle()?.blueComponent ?? 0) > 0.8
          && (middle()?.redComponent ?? 1) < 0.3
      }
    }

    private static func png(_ colour: CGColor) throws -> Data {
      let side = 200
      let context = try #require(
        CGContext(
          data: nil, width: side, height: side, bitsPerComponent: 8, bytesPerRow: 0,
          space: CGColorSpace(name: CGColorSpace.sRGB)!,
          bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue))
      context.setFillColor(colour)
      context.fill(CGRect(x: 0, y: 0, width: side, height: side))
      let image = try #require(context.makeImage())
      return try #require(
        NSBitmapImageRep(cgImage: image).representation(using: .png, properties: [:]))
    }
  #endif

  /// Neither a file that takes the place of another nor one that was lost shows what was drawn before.
  @Test func whatWasDrawnIsOfItsFileAlone() {
    func file(_ name: String, isLost: Bool = false) -> ShownFile {
      var file = ShownFile(name: "plan.pdf", blob: String(repeating: name, count: 64))
      file.isLost = isLost
      return file
    }
    let drawn = DrawnFile(blob: file("a").blob, image: Image(systemName: "doc"))
    #expect(drawn.image(of: file("a")) != nil)
    #expect(drawn.image(of: file("b")) == nil && drawn.image(of: file("a", isLost: true)) == nil)
    let large = DrawnFile(blob: file("a").blob, tooLarge: 60_000_000)
    #expect(large.size(of: file("a")) == 60_000_000 && large.size(of: file("b")) == nil)
  }

  @Test func aSignatureNeedsALiveLink() {
    var status = CardStatus()
    status.link = .noInternet
    let actions = catalog.actions(samples.card(samples.approval()), status)
    #expect(actions.isEmpty == false)
    for action in actions {
      if case .sign = action.effect { #expect(Words.disabled(action.effect, status) != nil) }
    }
  }

  /// Nothing that waited through a new pairing goes by itself, and nothing gets stuck.
  @Test func aHeldAnswerIsSentAgainOrDropped() async {
    let host = HarnessHost()
    let stage = Stage(host: host, catalog: catalog)
    let status = CardStatus(outbox: .held, held: "one")
    let card = samples.card(samples.approval())
    let actions = catalog.actions(card, status)
    #expect(actions.map(\.id) == ["send_again", "discard"])
    #expect(actions.allSatisfy { Words.disabled($0.effect, status) == nil })
    #expect(Words.status(card, status, thisDevice: nil) != nil)
    for action in actions { await stage.perform(action.effect, card: card) }
    #expect(host.sentAgain == ["one"] && host.discarded == ["one"])
  }

  /// A step says why it waits and has at most one button, made here and not by a bot.
  @Test func aStepHasItsNoteAndOneButton() {
    guard case .progress(let card) = Samples.waitingProgress else { return }
    func buttons(_ catalog: Catalog) -> [String?] {
      card.steps.map { $0.button(in: catalog)?.id }
    }
    // The screen for signing in comes with a later lane. Until then there is no button that does nothing.
    #expect(buttons(catalog) == [nil, "open_link", nil, nil])
    #expect(buttons(Catalog(registrations + [.surface(SignInSample.self)]))[0] == "sign_in")
    // What is over, left out or not begun asks nothing of the owner.
    for state in [ProgressStep.State.done, .skipped, .todo] {
      var step = card.steps[1]
      step.state = state
      #expect(step.button(in: catalog) == nil)
    }
    #expect(card.steps[0].shownNote == "It asks for a sign-in")
    #expect(card.steps[2].shownNote?.count == 80)
  }

  private struct SignInSample: Surface {
    static let id = "sign_in"
    static func screen(_ parameters: [String: String], _ context: SurfaceContext) -> some View {
      EmptyView()
    }
  }

  /// Beside another device or a refusal nobody can say that it was done.
  @Test func anApprovalWasAnswered() {
    #expect(Words.done(Samples().card(Samples().approval(), state: .resolved)) == "Answered")
    #expect(Words.done(Samples().card(Samples.draft(state: .discarded))) == "Discarded")
  }

  /// A file that is too large to be loaded unasked still says what it is.
  @Test func aFileThatWaitsSaysItsSize() {
    let file = ShownFile(FileCard(blob: "aa", name: "Harbour plans.pdf", preview: "3 pages"))
    #expect(file.facts == "PDF · 3 pages")
    #expect(file.waiting(31_000_000).facts == "PDF · 31 MB")
  }

  @Test func timesOfATripAreThoseOfThePlace() {
    let flight = LocalTime.both(.string("2027-05-03T14:05+02:00"), .string("2027-05-03T16:25Z"))
    #expect(flight.start == "2027-05-03T14:05")
    #expect(flight.until == "2027-05-03T16:25")
    let none = LocalTime.both(.string("soon"), .null)
    #expect(none.start == nil && none.until == nil)
  }
}

@MainActor @Suite struct FoundFiles {
  private func card(_ body: CardRecord.Body) throws -> FilesCard {
    try FilesModule.model(Samples().card(body))
  }

  @Test func aTapNamesOneFileOfThisCardAndNothingElse() throws {
    let actions = FilesModule.actions(try card(Samples.files()), CardStatus())
    #expect(actions.map(\.id) == ["pick.1-1", "pick.1-1-1", "pick.1-2", "more", "none"])
    guard case .answer(let tap) = actions[1].effect else { return #expect(Bool(false)) }
    #expect(tap.answer == .object(["action": .string("pick"), "candidate": .string("1-1-1")]))
  }

  @Test func nothingIsLeftToTapOnceOneIsChosenOrNoneWasFound() throws {
    for body in [Samples.files(chosen: "1-1"), Samples.files(isEmpty: true)] {
      #expect(FilesModule.actions(try card(body), CardStatus()).isEmpty)
    }
  }

  @Test func aPlaceThatDidNotAnswerIsNamed() throws {
    let lines = FilesModule.silent(try card(Samples.files(isEmpty: true)))
    #expect(lines.contains("Your cloud files did not answer in time."))
    #expect(lines.contains("Your space Work was not searched."))
    #expect(lines.count == 2)
    #expect(FilesModule.title(try card(Samples.files(isEmpty: true))).contains("did not find"))
  }
}

@MainActor @Suite struct Reminders {
  private let samples = Samples()

  @Test func everyAnswerNamesItsFiring() throws {
    let model = try ReminderModule.model(samples.card(Samples.reminder("Call")))
    let actions = ReminderModule.actions(model, CardStatus())
    #expect(
      actions.map(\.id) == ["done", "snooze_10m", "snooze_1h", "snooze_tomorrow", "edit"])
    for action in actions.dropLast() {
      guard case .queue(let mutation) = action.effect else { return #expect(Bool(false)) }
      #expect(mutation.route == "POST /reminders/poppy/remind-1/state")
      #expect(mutation.body["firingId"] == .string("poppy/remind-1:t:1"))
    }
  }

  @Test func aTimeIsWrittenAsTheClockShowsIt() throws {
    let zone = try #require(TimeZone(identifier: "Asia/Kolkata"))
    #expect(ReminderScreen.local(Date(timeIntervalSince1970: 0), in: zone) == "1970-01-01T05:30")
  }
}

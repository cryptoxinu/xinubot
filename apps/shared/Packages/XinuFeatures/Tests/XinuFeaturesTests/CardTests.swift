import Foundation
import Look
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
  @Test func draftSend() {
    let fixtures = samples.fixtures(.draft)
    #expect(CardHarness.run(DraftSend.self, on: DraftModule.self, fixtures: fixtures) == [])
  }
  @Test func approval() { #expect(check(ApprovalModule.self) == []) }
  @Test func file() { #expect(check(FileModule.self) == []) }
  @Test func progress() { #expect(check(ProgressModule.self) == []) }
  @Test func table() { #expect(check(TableModule.self) == []) }
  @Test func trip() { #expect(check(TripModule.self) == []) }
  @Test func digest() { #expect(check(DigestModule.self) == []) }
  @Test func view() { #expect(check(ViewModule.self) == []) }
  @Test func challenge() { #expect(check(ChallengeModule.self) == []) }
  @Test func signIn() { #expect(check(SignInModule.self) == []) }
  @Test func proposal() { #expect(check(ProposalModule.self) == []) }
  @Test func grantRenewal() { #expect(check(GrantRenewalModule.self) == []) }
  @Test func secretForm() { #expect(check(SecretFormModule.self) == []) }
  @Test func modelPicker() { #expect(check(PickerModule.self) == []) }
  @Test func house() { #expect(check(HouseModule.self) == []) }
  @Test func notice() { #expect(check(NoticeModule.self) == []) }
  @Test func mandate() { #expect(check(MandateModule.self) == []) }
  @Test func reminder() { #expect(check(ReminderModule.self) == []) }
  @Test func find() { #expect(check(FindModule.self) == []) }
  @Test func errand() { #expect(check(ErrandModule.self) == []) }
  @Test func call() { #expect(check(CallModule.self) == []) }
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
      .reminder, .errand, .call, .modelPicker, .find,
    ] {
      let body = samples.fixtures(kind)[0].card.body
      #expect(catalog.actions(samples.card(body, by: .bot), CardStatus()).isEmpty, "\(kind)")
    }
  }
}

/// Who makes which kind, as the daemon has it too (`cards.makers`): it stores no other card.
private let makers: [String: [String]] = {
  var root = URL(filePath: #filePath)
  for _ in 0..<7 { root.deleteLastPathComponent() }
  let file = root.appending(path: "proto/fixtures/card-creators.json")
  guard let data = try? Data(contentsOf: file) else { return [:] }
  return (try? JSONDecoder().decode([String: [String]].self, from: data)) ?? [:]
}()

@MainActor @Suite struct CardMakers {
  private let samples = Samples()
  private let catalog = Catalog(registrations)

  @Test func everyKindHasItsMakers() {
    #expect(Set(makers.keys) == Set(CardKind.known.map(\.rawValue)))
  }

  @Test(arguments: makers.keys.sorted())
  func aCardIsTakenFromItsMakersAlone(_ kind: String) throws {
    let fixture = try #require(samples.fixtures(CardKind(rawValue: kind)).first)
    #expect(Catalog.creators(of: fixture.card.body).map(\.rawValue) == makers[kind])
  }

  /// What a job has found or code has to ask is drawn as what it is, like the same card of a bot.
  @Test(arguments: makers.filter { $0.value.count == 2 }.keys.sorted())
  func whatCodeHandsOverIsNoStranger(_ kind: String) throws {
    let known = CardKind(rawValue: kind)
    let body = try #require(samples.fixtures(known).first).card.body
    let fixtures = [CardFields.CreatedBy.bot, .engine].map {
      CardHarness.Fixture("made by \($0.rawValue)", samples.card(body, by: $0))
    }
    #expect(CardHarness.check(catalog, fixtures: fixtures, kind: known) == [])
  }
}

@MainActor @Suite struct CardActions {
  private let samples = Samples()
  private let catalog = Catalog(registrations)

  private func ids(_ body: CardRecord.Body, _ status: CardStatus = CardStatus()) -> [String] {
    catalog.actions(samples.card(body), status).map(\.id)
  }

  @Test func aDraftIsSentOnlyWhileItIsThere() {
    #expect(ids(Samples.draft()) == ["edit", "discard", "send"])
    #expect(ids(Samples.draft(state: .prepared, action: "act_1")) == ["edit", "discard", "send"])
    #expect(ids(Samples.draft(canSend: .hostLocked)).contains("send"))
    #expect(!ids(Samples.draft(canSend: .copyOnly)).contains("send"))
    #expect(ids(Samples.draft(" \n ")) == ["edit", "discard"])
    #expect(!ids(Samples.draft(), CardStatus(draft: .discarded)).contains("send"))
    #expect(!ids(Samples.draft(state: .prepared, action: "act_1", held: true)).contains("send"))
    #expect(ids(Samples.draft(state: .expired), CardStatus(state: .expired)) == ["reopen"])
    #expect(ids(Samples.draft(state: .sending)) == [])
  }

  /// Only a file that was wholly looked into is called checked. Otherwise the card names what the owner has to look at.
  @Test func aFileThatCameBackSaysWhatNobodyCouldCheck() {
    func line(_ checked: FileHandoffCard.Checked, _ failed: [String]? = nil) -> String? {
      let body = Samples.fileHandoff(returned: "Scan.pdf", checked: checked, failed: failed)
      guard case .fileHandoff(let model) = body else { return nil }
      return FileHandoffModule.checked(model)?.line
    }
    #expect(line(.passed) == "The file was checked and is as it should be.")
    #expect(line(.none) == "This file was not checked, so please look at it.")
    #expect(
      line(.none, ["nothing under something else"])
        == "This could not be checked, so please look at it: nothing under something else.")
    #expect(line(.failed, ["page count"]) == "The file did not pass: page count.")
  }

  /// "These are all" and "Give back" come with what they are about, so neither is a button that the talk draws alone.
  @Test func whatIsBlackedOutIsAgreedToBelowItsPages() throws {
    #expect(ids(Samples.redactReview()) == [] && ids(Samples.fileHandoff()) == [])
    guard case .redactReview(let review) = Samples.redactReview(look: [2]) else {
      Issue.record("another kind")
      return
    }
    #expect(RedactReviewModule.line(review) == "3 places on 2 pages of Contract.pdf")
    #expect(RedactReviewModule.look(review)?.contains("page 2") == true)
    guard case .answer(let all) = RedactReviewModule.all(review) else {
      Issue.record("no answer")
      return
    }
    #expect(
      all.answer == .object(["action": .string("all"), "digest": .string(review.digest)]))
    // A place that was marked by mistake goes off by its number in the whole list.
    guard case .answer(let off) = RedactReviewModule.wrong(review, place: 1) else {
      Issue.record("no answer")
      return
    }
    #expect(
      off.answer
        == .object([
          "action": .string("wrong"), "digest": .string(review.digest), "place": .integer(1),
        ]))
  }

  /// What came back is never called finished, and a file opens as what it is.
  @Test func aDocumentSaysWhatItsFileIs() {
    func shown(_ format: DocumentCard.Format?, _ against: Int? = nil) -> [String?]? {
      guard case .document(let model) = Samples.document(format: format, comparedWith: against)
      else { return nil }
      return [DocumentModule.line(model), DocumentModule.file(model)?.name]
    }
    #expect(shown(nil) == ["Version 2 · Finished", "Lease for the boathouse v2.pdf"])
    #expect(shown(.docx) == ["Version 2 · Finished", "Lease for the boathouse v2.docx"])
    #expect(shown(.pptx) == ["Version 2 · Finished", "Lease for the boathouse v2.pptx"])
    #expect(shown(.unknown("odt")) == ["Version 2 · Finished", "Lease for the boathouse v2.file"])
    #expect(
      shown(.pdf, 1) == ["Given back · compared with version 1", "Lease for the boathouse v2.pdf"])
    if case .document(var model) = Samples.document(format: nil, comparedWith: nil) {
      #expect(DocumentModule.more(model) == "Where each value is from")
      model.fields = []
      #expect(DocumentModule.more(model) == "All that was found")
    }
  }

  @Test func aPlaceIsMarkedInPartsOfItsPage() {
    let size = CGSize(width: 200, height: 400)
    let area = RedactReviewModule.area(
      from: CGPoint(x: 150, y: 300), to: CGPoint(x: 50, y: 100), on: size)
    #expect(area == PageArea(left: 0.25, top: 0.25, right: 0.75, bottom: 0.75))
    let over = RedactReviewModule.area(
      from: CGPoint(x: -20, y: 0), to: CGPoint(x: 100, y: 900), on: size)
    #expect(over == PageArea(left: 0, top: 0, right: 0.5, bottom: 1))
    #expect(RedactReviewModule.area(from: .zero, to: CGPoint(x: 1, y: 1), on: size) == nil)
    #expect(RedactReviewModule.area(from: .zero, to: CGPoint(x: 90, y: 90), on: .zero) == nil)
  }

  @Test func aDraftSaysSoOnItsFile() {
    let card = FileCard(blob: "b", name: "Lease.docx", preview: "2 pages", note: "Only a draft")
    #expect(ShownFile(card).facts.contains("Only a draft"))
  }

  /// A rule is turned on, tried or left, and the no to one that nobody asked for says that it has no end.
  @Test func aRuleForTheHouseIsOfferedAndNotImposed() throws {
    func titles(_ body: CardRecord.Body) -> [String] {
      catalog.actions(samples.card(body), CardStatus()).map { String(localized: $0.title) }
    }
    #expect(titles(Samples.rule()) == ["Turn it on", "Try it now", "Not now"])
    #expect(
      titles(Samples.rule(offer: Samples.offerOfRule))
        == ["Make it", "Try it now", "Do not offer again"])
    #expect(titles(Samples.rule(version: nil)) == ["Turn it on", "Not now"], "an older server")

    guard case .proposal(let card) = Samples.rule(presence: .told), let rule = card.rule else {
      throw WrongBody()
    }
    let tries = catalog.actions(samples.card(.proposal(card)), CardStatus()).first {
      $0.id == "try"
    }
    guard case .atHome(let mutation) = tries?.effect else { throw WrongBody() }
    #expect(mutation.route == "POST /house/rules/primary/hall-light/try")
    #expect(mutation.body["version"] == .integer(1))

    let pieces = RuleText.pieces(rule)
    #expect(
      pieces == [
        .words("When"), .pill(rule.spans[1], 1), .words(", turn"), .pill(rule.spans[4], 4),
        .pill(rule.spans[6], 6), .words("."),
      ])
    #expect(RuleText.whole(rule) == "When the last of us leaves, turn off Hall light.")
    let span = rule.spans[4]
    let other = try #require(span.choices?.last)
    let change = try #require(RuleText.change(rule, span, to: other))
    #expect(change.route == "PATCH /house/rules/primary/hall-light")
    #expect(
      change.body
        == ["version": .integer(1), "field": .string("do.0"), "value": .string("on")])
    let same = try #require(span.choices?.first)
    #expect(RuleText.change(rule, span, to: same) == nil, "what stands there already")
  }

  /// The same signature is needed whichever answer is primary.
  @Test func aDoorIsOpenedByASignatureOnItsCard() throws {
    func actions(_ body: CardRecord.Body) -> [CardAction] {
      catalog.actions(samples.card(body), CardStatus())
    }
    func titles(_ body: CardRecord.Body) -> [String] {
      actions(body).map { String(localized: $0.title) }
    }
    let door = actions(Samples.opening())
    #expect(door.map(\.id) == ["no", "open"] && door.map(\.style) == [.main, .plain])
    guard case .atHome = door.first?.effect, case .openAtHome(let what)? = door.last?.effect else {
      throw WrongBody()
    }
    #expect(what.name == "Front door" && what.reason == "Unlock Front door")
    #expect(what.setting == HouseSetting(ability: .lock, value: .string("unlocked")))
    #expect(titles(Samples.opening()) == ["Keep locked", "Unlock once"])
    let order = Samples.opening(ordered: true)
    #expect(titles(order) == ["Not now", "Unlock"])
    #expect(actions(order).map(\.style) == [.plain, .main])
    guard case .openAtHome(let ordered)? = actions(order).last?.effect else { throw WrongBody() }
    #expect(ordered.setting == what.setting && ordered.part == what.part)
    let shut = HouseSetting(ability: .cover, value: .integer(0))
    let open = HouseSetting(ability: .cover, value: .integer(100))
    #expect(
      titles(Samples.opening("Garage door", .garage, now: shut, to: open))
        == ["Keep closed", "Open once"])
    let warm = HouseSetting(ability: .target, value: .integer(280))
    #expect(
      titles(Samples.opening("Heating", .thermostat, now: warm, to: warm))
        == ["Leave it", "Set 28° once"])
    #expect(
      titles(Samples.opening("Heating", .thermostat, now: warm, to: warm, ordered: true))
        == ["Not now", "Set 28°"])
    let off = HouseSetting(ability: .mode, value: .string("disarmed"))
    #expect(
      titles(Samples.opening("Alarm", .alarm, now: off, to: off)) == ["Keep armed", "Disarm once"])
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
    func titles(_ ask: HouseAsk) -> [String] {
      catalog.actions(samples.card(Samples.house(until: 0, ask: ask)), CardStatus())
        .map { String(localized: $0.title) }
    }
    #expect(titles(Samples.askDo) == ["Not now", "Turn off"])
    let homes = [HouseAskHome(name: "Home"), HouseAskHome(home: "dev_lake", name: "Lake house")]
    let house = HouseAsk(kind: .house, message: "msg_1", homes: homes, parts: [], set: [])
    #expect(titles(house) == ["Home", "Lake house"])
    let answers = catalog.actions(
      samples.card(Samples.house(until: 0, ask: house)), CardStatus()
    ).compactMap { action -> JSONValue? in
      if case .atHome(let mutation) = action.effect { mutation.body["answer"] } else { nil }
    }
    #expect(
      answers == [
        .object(["action": .string("house")]),
        .object(["action": .string("house"), "home": .string("dev_lake")]),
      ], "without a home it is the house of the server")
    var more = Samples.askDo
    more.set = []
    #expect(titles(more) == ["Not now", "Do it"], "more than one thing has no word of its own")
    #expect(Words.problem(HouseError.notSent) == "Not sent: no way to the server.")
    #expect(Words.problem(HouseError.noWord) == "Not known whether it was done.")
    #expect(!Words.problem(NoWord()).contains("Nothing was done"))
    #expect(Words.problem(TransportError.hostSilent).contains("Nothing was done"))
    // Only the Mac knows what holds "Resume" up after a way back, and how to go on.
    let rests = { (message: String) in
      Words.problem(
        DaemonError.refused(
          ErrorBody(
            code: .conflict, message: message, retryable: false,
            details: ["reason": .string("update_settles")])))
    }
    #expect(rests("Make room on the disk of your Mac") == "Make room on the disk of your Mac.")
    #expect(rests("").hasSuffix("is being switched off again. Try again in a minute."))
    let line = HouseModule.split("Turned off 3 things. Left on: Hall light.")
    #expect(line.lead == "Turned off 3 things.")
    #expect(line.rest == "Left on: Hall light.")
  }

  @Test func theHouseShowsWhatIsOnBeforeAskingToTurnItOff() throws {
    let pending = try HouseModule.model(samples.card(Samples.house(until: 0, ask: Samples.askDo)))
    let done = try HouseModule.model(samples.card(Samples.house(until: 0)))
    let ask = try #require(pending.body.ask)
    #expect(pending.body.parts.map(\.id) == ask.parts)
    #expect(pending.body.undo == nil)
    #expect(ask.set == [HouseSetting(ability: .power, value: .string("off"))])
    for part in pending.body.parts {
      #expect(part.state == HouseSetting(ability: .power, value: .string("on")))
      let after = try #require(done.body.parts.first { $0.id == part.id })
      #expect(after.state == ask.set.first)
    }
  }

  @Test func acceptingTheEditsStillAsksForASignatureWhenRequired() throws {
    let card = samples.card(Samples.proposal())
    let actions = catalog.actions(card, CardStatus())
    #expect(actions.map { String(localized: $0.title) } == ["Accept changes", "Decline"])
    let accept = try #require(actions.first { $0.id == "keep" })
    guard case .now(let mutation, .owner(let body)?) = accept.effect else {
      Issue.record("No signature offered for the change")
      return
    }
    #expect(mutation.body == ["decision": .string("accept")])
    #expect(OwnerWords.title(body, Samples.diff) == "Accept these changes")
    #expect(OwnerWords.act(body, Samples.diff) == "Accept changes")
    guard case .proposal(var proposal) = body else { throw WrongBody() }
    #expect(!proposal.confirmReplace)
    proposal.confirmReplace = true
    #expect(OwnerWords.act(.proposal(proposal), Samples.diff) == "Replace")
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

  /// Time is given with a tap, and money only with a signature on the figure that the button names.
  @Test func longWorkGoesOnWithATapOrASignature() throws {
    #expect(ids(Samples.longWork(raises: false)) == ["go_on", "stop_here"])
    let card = samples.card(Samples.longWork(raises: true))
    let actions = catalog.actions(card, CardStatus())
    #expect(actions.map(\.id) == ["raise", "stop_here"])
    #expect(actions.last.map { String(localized: $0.title) } == "End the job")
    #expect(actions.last?.style == .destructive && actions.last?.confirm != nil)
    guard case .sign(.owner(.limit(let limit)))? = actions.first?.effect else {
      Issue.record("it asks for no signature")
      return
    }
    #expect(limit.limit == "run")
    #expect(limit.ceilingMicro == 8_000_000)
    #expect(limit.runId == "run_01JZ0000000000000000000009")
    // A bot cannot put up such a card.
    #expect(catalog.actions(samples.card(card.body, by: .bot), CardStatus()).isEmpty)
  }

  /// When two limits stand in the way of the same work, one tap signs both, and the sheet names each.
  @Test func oneTapRaisesAllThatIsNarrow() throws {
    let card = samples.card(
      .notice(
        NoticeCard(
          code: "long_work_waits", text: "“Sort all my photos” waits for you.",
          actions: [.raise, .stopHere],
          raise: NoticeRaise(
            limit: .day, ceilingMicro: 6_000_000,
            also: [NoticeRaisePart(limit: .month, ceilingMicro: 60_000_000)]))))
    let raise = try #require(catalog.actions(card, CardStatus()).first)
    #expect(String(localized: raise.title) == "Raise both")
    guard case .sign(.limits(let limits)) = raise.effect else {
      Issue.record("it does not ask for both")
      return
    }
    #expect(limits.map(\.limit) == ["day", "month"])
    #expect(limits.map(\.ceilingMicro) == [6_000_000, 60_000_000])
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

  /// A limit that is nearly used up is told in the daemon's own words, and an OK is all that it asks.
  @Test func aLimitThatIsNearlyUsedUpSaysSo() throws {
    let words = "The monthly spending limit of January is nearly used up: $8.70 of $10.00."
    let card = samples.card(Samples.notice(words, code: "budget_warning", [.ack]))
    #expect(try NoticeModule.model(card).text == words)
    #expect(catalog.actions(card, CardStatus()).map(\.id) == ["ack"])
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

  /// "Open" on a notice leads to the one rule, limit or permission that it names, and changes nothing.
  @Test func aNoticeLeadsToTheRuleThatItNames() async throws {
    func way(_ values: JSONObject) -> ActionEffect? {
      NoticeModule.way(to: NoticePlace(place: .editorAt, values: values))
    }
    let stage = Stage(host: HarnessHost(), catalog: catalog)
    await stage.perform(
      try #require(
        way([
          "rule": .string("mode.ask"), "bot": .string("poppy"), "space": .string("work"),
          "act": .string("calendar.create"),
        ])), card: nil)
    #expect(
      stage.rule
        == .rule(.init(ids: ["mode.ask"], bot: "poppy", space: "work", act: "calendar.create")))
    #expect(stage.surface == nil && stage.signing == nil)
    await stage.perform(try #require(way(["limit": .string("day")])), card: nil)
    #expect(stage.rule == .limit("day"))
    await stage.perform(
      try #require(
        way(["limit": .string("run"), "run": .string("run_1"), "ceilingMicro": .integer(5)])),
      card: nil)
    #expect(stage.rule == .limit("run", run: "run_1", now: 5))
    await stage.perform(try #require(way(["grant": .string("grt_1")])), card: nil)
    #expect(stage.rule == .grant("grt_1"))
    #expect(way(["something": .string("new")]) == nil && way([:]) == nil)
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

  @Test func whatWasTooMuchGoesOnWithOneTap() {
    let held = Samples.notice("Its way is closed.", code: "own_mac_pace", [.goOn])
    #expect(ids(held) == ["go_on"])
    let words = { (body: CardRecord.Body) in
      catalog.actions(samples.card(body), CardStatus()).map { String(localized: $0.title) }
    }
    #expect(words(held) == ["Let it go on"])
    #expect(words(Samples.longWork(raises: false)) == ["Go on", "End the job"])
    #expect(ids(held, CardStatus(state: .resolved)) == [])
  }

  @Test func workThatWasMissedCanBeRunNow() {
    let missed = Samples.notice("It did not run.", code: "automation_missed", [.runNow, .ack])
    let actions = catalog.actions(samples.card(missed), CardStatus())
    #expect(actions.map(\.id) == ["run_now", "ack"])
    #expect(actions.map(\.style) == [.main, .plain])
  }

  @Test func anOrderWhoseConnectionBrokeIsSentAgainWithOneTap() {
    let broke = Samples.notice("It broke.", code: "connection_broke", [.goOn, .ack])
    let actions = catalog.actions(samples.card(broke), CardStatus())
    #expect(actions.map(\.id) == ["go_on", "ack"])
    #expect(actions.first.map { String(localized: $0.title) } == "Try again")
    #expect(actions.map(\.style) == [.main, .plain])
  }

  /// The daemon has the words, as only it knows what else may have been meant.
  @Test func whatWasMeantInsteadIsOnePlainTap() {
    let made = NoticeCard(
      code: "reminder_made", text: "Reminder set for Friday at 14:00.",
      actions: [.other, .undo, .open], other: NoticeOther(label: "02:00 instead"))
    let actions = catalog.actions(samples.card(.notice(made)), CardStatus())
    #expect(actions.map(\.id) == ["other", "undo", "open"])
    #expect(actions.first.map { String(localized: $0.title) } == "02:00 instead")
    #expect(actions.first?.style == .plain)
    let bare = NoticeCard(code: "x", text: "", actions: [.other, .ack])
    #expect(ids(.notice(bare)) == ["ack"], "without its words it is no button")
  }

  /// The notice can be about somebody else by the time the tap arrives, so it says whom the owner had read of.
  @Test func aTapAboutWhoeverTriedNamesThatTry() {
    let tried = NoticeCard(
      code: "who_tried", text: "Ann asks for money.", actions: [.other, .iKnowThem, .undo, .ack],
      opens: NoticePlace(place: .attempts, id: "try_1"), other: NoticeOther(label: "Block sender"))
    let answers = catalog.actions(samples.card(.notice(tried)), CardStatus()).map { action in
      guard case .answer(let body) = action.effect else { return JSONValue.null }
      return body.answer
    }
    func about(_ action: String) -> JSONValue {
      .object(["action": .string(action), "about": .string("try_1")])
    }
    #expect(
      answers == [
        about("other"), about("i_know_them"), about("undo"), .object(["action": .string("ack")]),
      ])
  }

  @Test func aSheetIsFollowedAndLetGoByItsButtons() {
    let filled = Samples.notice("7 rows.", code: "tracker_filled", [.undo, .follow, .ack])
    #expect(ids(filled) == ["undo", "follow", "ack"])
    let held = Samples.notice("Not for now.", code: "sheet_held", [.useNow, .unfollow])
    #expect(ids(held) == ["use_now", "unfollow"])
  }

  /// Nobody knows whether it was made, and no "OK" puts that away: it is looked for, or the owner says it.
  @Test func whatNobodyCanConfirmIsLookedForOrSettledByTheOwner() {
    func titles(_ actions: [NoticeAction]) -> [String] {
      catalog.actions(
        samples.card(Samples.notice("Not known.", code: "outcome_unknown", actions)), CardStatus()
      ).map { String(localized: $0.title) }
    }
    #expect(titles([.lookAgain, .notThere]) == ["Look again", "It is not there"])
    #expect(titles([.lookAgain, .notDone]) == ["Look again", "It was not done"])
    #expect(titles([.iKnowThem, .ack]) == ["I know them", "Got it"])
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
    guard case .progress(let card) = Samples.progressLimits else { return }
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
    #expect(card.steps[2].shownNote?.hasSuffix("…") == true)
    let exact = String(repeating: "a", count: 80)
    #expect(ProgressStep(label: "Read", state: .doing, note: exact).shownNote == exact)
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

  @Test func theSpreadsheetListsTheSamePlacesAsTheTable() throws {
    guard case .table(let table) = Samples.table, case .file(let file) = Samples.file else {
      throw WrongBody()
    }
    let lines = String(decoding: Samples.fileData, as: UTF8.self).split(separator: "\n")
    let places = lines.dropFirst().map { String($0.prefix { $0 != "," }) }
    #expect(places == table.rows.compactMap(\.first))
    #expect(file.preview == "\(places.count) places, prices per night")
  }

  /// A file that is too large to be loaded unasked still says what it is.
  @Test func aFileThatWaitsSaysItsSize() {
    let file = ShownFile(FileCard(blob: "aa", name: "Harbour plans.pdf", preview: "3 pages"))
    #expect(file.facts == "PDF · 3 pages")
    #expect(file.waiting(31_000_000).facts == "PDF · 31 MB")
  }

  /// A picture is drawn without its name, so who made it and what it cost stands below.
  @Test func aPictureSaysWhoMadeIt() {
    func file(_ name: String, _ line: String?) -> ShownFile {
      ShownFile(FileCard(blob: name, name: name + ".png", preview: line))
    }
    let line = "Made by GPT Image 2.6 Flare · $0.04"
    #expect(PictureStrip.lines([file("a", line)]) == [line])
    #expect(PictureStrip.lines([file("a", nil), file("b", "")]).isEmpty)
    let several = [file("a", line), file("b", "3 of 4"), file("c", line)]
    #expect(PictureStrip.lines(several) == [line, "3 of 4"])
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

  @Test func aMacThatFellAsleepCanBeWaitedForOrStopped() throws {
    var model = try card(Samples.files(isEmpty: true))
    model.looked = [LookedPlace(label: "Desk", mac: "desk", state: .timedOut, found: 0)]
    #expect(FilesModule.actions(model, CardStatus()).map(\.id) == ["look_when_on"])
    model.looked[0].waiting = true
    #expect(FilesModule.actions(model, CardStatus()).map(\.id) == ["none"])
    #expect(FilesModule.silent(model).first?.contains("reconnects") == true)
  }

  @Test func theDraftAndWhomItGoesToStandWithTheFiles() throws {
    var model = try card(Samples.files())
    #expect(FilesModule.goal(model) == nil && FilesModule.people(model).isEmpty)
    let many = (1...18).map { RecipientName(handle: "p\($0)@firm.example", kind: .to) }
    model.draft = FilesDraft(
      channel: "mail", subject: "The lease", accountName: "Home",
      recipients: [RecipientName(handle: "dana@firm.example", name: "Dana Reed")] + many + [
        RecipientName(handle: "kim@firm.example", kind: .cc),
        RecipientName(handle: "lee@firm.example", kind: .bcc),
      ], more: 0)
    #expect(FilesModule.title(model) == "Which file shall I attach?")
    #expect(FilesModule.goal(model) == "Your draft “The lease”, from Home")
    let people = FilesModule.people(model)
    #expect(people.count == 3, "\(people)")
    #expect(people.first?.hasPrefix("To: Dana Reed (dana@firm.example)") == true)
    for person in many { #expect(people.first?.contains(person.handle) == true) }
    #expect(
      people.dropFirst() == ["Copy to: kim@firm.example", "Hidden copy to: lee@firm.example"])
    model.draft?.more = 2
    #expect(FilesModule.people(model).last == "And 2 others")
  }

  @Test func aPlaceThatWasLookedThroughByNameSaysThatItWasCutToo() throws {
    var model = try card(Samples.files())
    model.looked = [
      LookedPlace(
        label: "Your folder Papers", state: .searched, found: 0, namesOnly: true, cut: true)
    ]
    #expect(
      FilesModule.searched(model)
        == "I looked in Your folder Papers (by name only, not all of it).")
  }

  @Test func whatCouldNotBeFoundByItsTextIsSaid() throws {
    var model = try card(Samples.files())
    #expect(FilesModule.limits(model).isEmpty)
    model.looked = [
      LookedPlace(
        label: "Your folder Papers", state: .searched, found: 0, limits: [.partsByName, .archives])
    ]
    #expect(
      FilesModule.limits(model) == [
        "Your folder Papers: some folders by name only and nothing inside archives."
      ])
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
    #expect(ReminderEdit.local(Date(timeIntervalSince1970: 0), in: zone) == "1970-01-01T05:30")
  }
}

/// `DigestCardTests` of L20: each item has its own acts, and acting on one leaves the others.
@MainActor @Suite struct DigestCards {
  private let samples = Samples()
  private let catalog = Catalog(registrations)
  private static let gathered = "crd_01JZ0000000000000000000009"

  private func model(_ body: CardRecord.Body) throws -> DigestModule.Model {
    try DigestModule.model(samples.card(body))
  }

  /// The card of a morning is made by code, and one gather of a bot by that bot. Both are shown.
  @Test func theMorningCardIsNoStranger() {
    for maker in [CardFields.CreatedBy.bot, .engine] {
      let made = samples.card(samples.morning, by: maker)
      let fixture = CardHarness.Fixture("made by \(maker.rawValue)", made)
      #expect(CardHarness.check(catalog, fixtures: [fixture], kind: .digest) == [])
    }
  }

  @Test func eachItemHasItsOwnActs() throws {
    let items = try model(samples.digest()).body.items
    #expect(items.map(\.answers) == [[.draftReply, .dismiss], [], [.dismiss]])
    #expect(items.map(\.asks) == [true, false, false])
    // Where the daemon offers no reply, there is no button for one.
    var item = items[0]
    item.actions = [.open, .dismiss, .unknown("snooze")]
    #expect(item.answers == [.dismiss])
  }

  @Test func anItemOpensWhereItIs() {
    let card = "crd_01JZ0000000000000000000001"
    func way(_ item: DigestItem) -> DigestModule.Way? { DigestModule.way(to: item, on: card) }
    let page = URL(string: "https://mail.example/3")!
    #expect(way(Samples.item("one", "")) == .page(page))
    let whole = DigestSource(kind: "card", ref: Self.gathered)
    #expect(way(Samples.item("x", "", link: "", source: whole)) == .card(Self.gathered))
    // An item of the morning card without an address leads to the card that it came on.
    #expect(way(Samples.item("\(Self.gathered)/one", "", link: "")) == .card(Self.gathered))
    // Nothing leads to itself, to another app, or nowhere.
    for (id, link) in [
      ("one", ""), ("\(card)/one", ""), ("one", "xinubot://approve"), ("one", "http://a.example"),
      ("one", "javascript:x"),
    ] {
      #expect(way(Samples.item(id, "", link: link)) == nil, "\(id) \(link)")
    }
    var closed = Samples.item("one", "")
    closed.actions = [.dismiss]
    #expect(way(closed) == nil)
  }

  /// The whole address is shown before a page opens.
  @Test func aPageIsNotOpenedUnseen() throws {
    let host = HarnessHost()
    let stage = Stage(host: host, catalog: catalog)
    DigestModule.open(.page(try #require(URL(string: "https://mail.example/3"))), on: stage)
    #expect(stage.link?.url.absoluteString == "https://mail.example/3" && host.browsed.isEmpty)
    DigestModule.open(.card(Self.gathered), on: stage)
    #expect(stage.opened == Self.gathered)
  }

  @Test func oneTapAnswersOneItem() async throws {
    let host = HarnessHost()
    let stage = Stage(host: host, catalog: catalog)
    let model = try model(samples.digest())
    await DigestModule.answer(model.body.items[2], .dismiss, of: model, on: stage)
    let sent = try #require(host.sentNow.first)
    #expect(sent.route == "POST /cards/\(model.card)/answer" && sent.cardId == model.card)
    #expect(
      sent.body == ["answer": .object(["item": .string("plan"), "action": .string("dismiss")])])
    // Nothing waits in the outbox, where it would close the card for the other items.
    #expect(host.queued.isEmpty && stage.talk == nil)
  }

  /// The owner is taken to the talk in which the reply is written, and a refusal is said.
  @Test func aReplyIsWrittenInItsTalk() async throws {
    let host = HarnessHost()
    let stage = Stage(host: host, catalog: catalog)
    let model = try model(samples.digest())
    host.answer = .object(["threadId": .string("thr_reply")])
    await DigestModule.answer(model.body.items[0], .draftReply, of: model, on: stage)
    #expect(stage.talk == "thr_reply" && stage.problem == nil)
    stage.talk = nil
    host.refusal = TransportError.hostSilent
    await DigestModule.answer(model.body.items[0], .draftReply, of: model, on: stage)
    #expect(stage.talk == nil && stage.problem != nil)
  }

  /// A talk has room for some of them. What asks is among those, wherever it stands on the card.
  @Test func whatAsksIsNeverCutFirst() throws {
    let morning = try model(samples.morning)
    let shown = DigestModule.shown(morning.body.items, limit: DigestModule.itemsInTalk)
    #expect(
      shown.map(\.title) == [
        "Offer 1 for the roof", "Offer 2 for the roof", "Offer 4 for the roof",
        "The minutes of the board",
      ])
    #expect(DigestModule.shown(morning.body.items, limit: nil) == morning.body.items)
    #expect(DigestModule.facts(morning) == "6 items · 2 ask you")
    #expect(DigestModule.facts(try model(samples.digest())) == "3 items · 1 asks you")
    #expect(DigestModule.facts(try model(samples.digest("", []))) == nil)
    #expect(try model(samples.digest("", [])).title == "Digest")
  }

  /// It never passes for everything when it is not.
  @Test func whatIsMissingIsSaid() throws {
    let now = Date.now
    let body = try model(samples.morning).body
    let lines = DigestModule.missing(body, limit: nil, now: now)
    #expect(lines.count == 2 && lines[0].hasPrefix("Not read from "))
    #expect(lines[1] == "3 more are not on this card.")
    var many = body
    many.range.gaps = Array(repeating: body.range.gaps[0], count: 5)
    #expect(DigestModule.missing(many, limit: 4, now: now).count == 2)
    #expect(DigestModule.missing(many, limit: nil, now: now).count == 6)
    #expect(DigestModule.missing(try model(samples.digest()).body, limit: 4, now: now) == [])
  }

  /// What is asked in the list of what needs the owner is the first that still asks.
  @Test func anItemThatIsDoneAsksNoMore() {
    let two = [
      Samples.item("a", "The key", "Where?", asks: true, done: true),
      Samples.item("b", "The rent", "Paid?", asks: true),
    ]
    let card = samples.card(samples.digest("Mail", two))
    #expect(NeedWords.question(card) == "The rent" && NeedWords.line(card) == "Paid?")
  }

  #if os(macOS)
    /// VoiceOver reads who it is from, what it is and that it is done, and has the acts of each.
    @Test func itIsReadItemByItem() async throws {
      let stage = Stage(host: HarnessHost(), catalog: catalog)
      let card = samples.card(samples.digest())
      func heard(_ state: CardState) -> Heard {
        Heard(
          CardFrame(
            card: card, status: CardStatus(state: state),
            bot: BotFace(slug: "poppy", name: "Poppy", shape: .egg, colour: .tomato), stage: stage))
      }
      let open = heard(.open)
      try await eventually("the items are read") {
        open.words.contains { $0.contains("dana@firm.example") && $0.contains("The key") }
          && open.words.contains { $0.contains("The rent of January") && $0.contains("Done") }
      }
      func count(_ heard: Heard, _ word: String) -> Int { heard.words.count { $0 == word } }
      #expect(count(open, "Draft a reply") == 1)
      #expect(count(open, "Dismiss") == 2 && count(open, "Open") == 3)
      // Once the card is answered it can still be read, and nothing on it answers.
      let answered = heard(.resolved)
      try await eventually("the answered card is read") { count(answered, "Open") == 3 }
      #expect(count(answered, "Dismiss") == 0 && count(answered, "Draft a reply") == 0)
    }
  #endif
}

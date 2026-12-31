import Testing
import XinuCards
import XinuProtocol
import XinuSync

@testable import XinuFeatures

/// What the owner can say about a draft, and what becomes of their words when the bot changes it meanwhile.
@MainActor @Suite struct DraftTests {
  private let samples = Samples()

  private func draft(_ text: String = Samples.draftText, rev: Int = 3) -> DraftCard {
    guard case .draft(let body) = Samples.draft(text, rev: rev) else {
      preconditionFailure("no draft")
    }
    return body
  }
  private func model(_ body: DraftCard) throws -> DraftModule.Model {
    try DraftModule.model(samples.card(.draft(body)))
  }

  @Test func aGuessedReaderIsCorrectedWithOneTap() throws {
    var body = draft()
    #expect(try model(body).reader == nil)
    body.audience = DraftAudience(
      handle: "mara@pension-alder.example", entity: "ent_1", name: "Mara Lind", taken: "logistics",
      choices: ["logistics", "close_friend"])
    let reader = try #require(try model(body).reader)
    #expect(reader.who == "Mara Lind")
    #expect(reader.kinds.map(\.isTaken) == [true, false])
    #expect(reader.kinds.map(\.title).allSatisfy { !$0.contains("_") })
    #expect(
      reader.answer("close_friend", for: .person)
        == CardAnswerBody(
          action: "audience",
          [
            "audience": .string("close_friend"), "scope": .string("person"),
            "entity": .string("ent_1"),
          ]))
    #expect(
      reader.answer("close_friend", for: .thread)
        == CardAnswerBody(
          action: "audience", ["audience": .string("close_friend"), "scope": .string("thread")]))
    // Nobody has a row for this one yet, so the address names them.
    body.audience?.entity = nil
    body.audience?.name = nil
    let unknown = try #require(try model(body).reader)
    #expect(unknown.who == "mara@pension-alder.example")
    #expect(
      unknown.answer("logistics", for: .person)
        == CardAnswerBody(
          action: "audience",
          [
            "audience": .string("logistics"), "scope": .string("person"),
            "handle": .string("mara@pension-alder.example"),
          ]))
    body.state = .discarded
    #expect(try model(body).reader == nil)
  }

  /// One line says how the mail leaves, with sending and without it.
  @Test func theCardSaysHowItLeaves() throws {
    let open = CardStatus(state: .open, outbox: nil, held: nil, now: .now)
    let mail = draft()
    func way(_ ids: String...) -> DraftWay.Way? {
      DraftWay.way(
        mail, open,
        ids.map { CardAction(id: $0, title: "", effect: .answer(CardAnswerBody(action: $0))) })
    }
    func words(_ way: DraftWay.Way) -> String? {
      DraftWay.words(way, mail).map { String(localized: $0) }
    }
    #expect(way("send", "edit", "discard") == .send)
    #expect(way("handoff", "edit") == .messages && way("copy_text", "edit") == .copy)
    #expect(way("edit", "discard") == .nowhere, "sending is off in this version")
    for way in [DraftWay.Way.send, .messages, .copy, .nowhere] {
      #expect(try #require(words(way)).hasPrefix("Not sent. "))
    }
    #expect(words(.nowhere) == "Not sent. This version cannot send it.")
  }

  @Test func aRestoredDraftMakesNoPromiseThatItWasNotSent() {
    var mail = draft()
    mail.mayHaveGone = "This may have gone before."
    for way in [DraftWay.Way.send, .messages, .copy, .nowhere] {
      #expect(DraftWay.words(way, mail) == nil)
    }
  }

  @Test func onlyTheOwnerJoinsTwoAddresses() throws {
    var body = draft()
    #expect(try model(body).twin == nil)
    body.samePerson = SamePerson(
      handle: "mara@post.example", entity: "ent_1", name: "Mara Lind", known: "mara@lind.example")
    let twin = try #require(try model(body).twin)
    #expect(
      twin.question == "Is mara@post.example the same person as Mara Lind, mara@lind.example?")
    #expect(
      twin.answer
        == CardAnswerBody(
          action: "join",
          ["handle": .string("mara@post.example"), "entity": .string("ent_1")]))
    #expect(
      twin.apart
        == CardAnswerBody(
          action: "apart",
          ["handle": .string("mara@post.example"), "entity": .string("ent_1")]))
    body.samePerson?.known = ""
    #expect(try model(body).twin?.question == "Is mara@post.example the Mara Lind you know?")
  }

  /// The question about two addresses stands on the card once.
  @Test func aQuestionIsNoNoteAsWell() {
    var body = draft()
    body.flags = [.firstContact, .samePerson]
    #expect(DraftNotes.flags(body) == [.firstContact, .samePerson])
    body.samePerson = SamePerson(
      handle: "mara@post.example", entity: "ent_1", name: "Mara Lind", known: "")
    #expect(DraftNotes.flags(body) == [.firstContact])
  }

  @Test func theWordsOfTheDaemonStandBeforeTheGeneralOnes() {
    var body = draft()
    body.flags = [.claimOpen, .otherLanguage]
    body.notes = [DraftNote(flag: .claimOpen, text: "Not known: the time")]
    #expect(DraftNotes.note(.claimOpen, in: body) == "Not known: the time")
    #expect(DraftNotes.note(.otherLanguage, in: body) == nil)
    #expect(DraftNotes.words(.otherLanguage) == "I cannot check the style in this language")
    #expect(DraftNotes.words(NoGrant.language) != DraftNotes.words(NoGrant.unknown("x")))
    #expect(DraftNotes.words(NoGrant.public) != DraftNotes.words(NoGrant.unknown("x")))
  }

  @Test func whatTheOwnerTypesOutlivesARewrite() {
    var typing = DraftTyping(draft("Friday works.", rev: 3))
    typing.meet(draft("Friday works for us.", rev: 4))
    // Nothing was typed yet, so the editor shows the new words.
    #expect(typing.now.text == "Friday works for us.")
    #expect(!typing.isBehind)

    typing.now.text = "Friday is fine, at noon?"
    typing.meet(draft("Friday works for us. Is noon good?", rev: 5))
    #expect(typing.now.text == "Friday is fine, at noon?")
    #expect(typing.isBehind)
    // What they left alone goes on following the card.
    var other = draft("Friday works for us. Is noon good?", rev: 6)
    other.withSignature = false
    typing.meet(other)
    #expect(typing.now.text == "Friday is fine, at noon?")
    #expect(!typing.now.withSignature)
    #expect(typing.isBehind)

    // Their own words come back with the next revision, once they are saved.
    var saved = other
    saved.text = typing.now.text
    saved.rev = 7
    typing.meet(saved)
    #expect(!typing.isBehind)
    #expect(typing.now == typing.card)
  }

  @Test func aNewRevisionWithTheSameWordsIsNoConflict() {
    var typing = DraftTyping(draft("Friday works.", rev: 3))
    typing.now.text = "Friday is fine."
    typing.meet(draft("Friday works.", rev: 4))
    #expect(typing.now.text == "Friday is fine.")
    #expect(!typing.isBehind)
  }

  @Test(arguments: [4, 5])
  func savedReadersFollowTheCardUnlessEditedAgain(revision: Int) throws {
    let original = draft(rev: 3)
    var typing = DraftTyping(original)
    typing.now.to = "Sam@Bücher.example"
    typing.now.copies = "Ann@Firm.example"
    typing.now.hidden = "Kim@Firm.example"
    typing.submitting(rev: original.rev)
    let kept = try #require(typing.kept)
    var saved = draft(rev: revision)
    if revision == 5 { saved.text = "Updated elsewhere." }
    var mail = Samples.mail
    mail.to = ["sam@xn--bcher-kva.example"]
    mail.cc = ["ann@firm.example"]
    mail.bcc = ["kim@firm.example"]
    saved.target = .mail(mail)

    var more = typing
    more.now.to = "next@firm.example"
    more.meet(saved)
    #expect(more.now.to == "next@firm.example" && more.kept != nil && !more.isBehind)
    var reopened = DraftTyping(saved)
    reopened.goOn(from: kept)
    #expect(reopened.kept == nil && !reopened.isBehind)
    var concurrent = typing
    mail.to = ["another@firm.example"]
    var other = saved
    other.target = .mail(mail)
    concurrent.meet(other)
    #expect(concurrent.isBehind && concurrent.now.to == typing.now.to)
    typing.meet(saved)
    #expect(typing.now == typing.card && typing.kept == nil && !typing.isBehind)
    typing.now.to = "SAM@Bücher.example"
    typing.submitting(rev: saved.rev)
    #expect(typing.kept == nil, "a change of spelling alone needs no new revision")
  }

  // MARK: Files

  private func file(_ name: String, _ letter: String = "a") -> SignedAttachment {
    SignedAttachment(name: name, sha256: String(repeating: letter, count: 64), size: 5)
  }
  private func draft(with files: [SignedAttachment], rev: Int = 3) -> DraftCard {
    var body = draft(rev: rev)
    var mail = Samples.mail
    mail.attachments = files
    body.target = .mail(mail)
    return body
  }

  @Test func aFileIsTakenOutAndTheRestGoesAsItWas() {
    let (plan, map) = (file("plan.pdf"), file("map.png", "b"))
    let body = draft(with: [plan, map])
    var typing = DraftTyping(body)
    #expect(typing.target(of: body) == body.target)
    typing.takeOut(plan)
    #expect(typing.filesLeft == [map])
    guard case .mail(let mail) = typing.target(of: body) else {
      Issue.record("it is no mail any more")
      return
    }
    var wanted = Samples.mail
    wanted.attachments = [map]
    #expect(mail == wanted, "nothing else of it has changed")
    typing.putBack(plan)
    #expect(typing.target(of: body) == body.target && typing.now == typing.card)
  }

  /// The same file can be there twice, and one tap takes one of them out.
  @Test func oneOfTwoSameFilesIsTakenOut() {
    let plan = file("plan.pdf")
    var typing = DraftTyping(draft(with: [plan, plan]))
    typing.takeOut(plan)
    #expect(typing.filesLeft == [plan])
    typing.takeOut(plan)
    typing.takeOut(plan)
    #expect(typing.filesLeft.isEmpty && typing.now.without.count == 2)
  }

  /// Saved, the card has one of them left, and that one stays: here, after the next change, and after an end of the app.
  @Test func theOtherOfTwoSameFilesStaysOnceItIsSaved() throws {
    let (plan, map) = (file("plan.pdf"), file("map.png", "b"))
    var typing = DraftTyping(draft(with: [plan, plan]))
    typing.takeOut(plan)
    let kept = try #require(typing.kept)
    let saved = draft(with: [plan], rev: 4)
    typing.meet(saved)
    #expect(typing.filesLeft == [plan] && typing.now.without.isEmpty && typing.kept == nil)
    #expect(typing.target(of: saved) == saved.target, "saving again takes nothing more")

    var next = DraftTyping(saved)
    next.goOn(from: kept)
    #expect(next.filesLeft == [plan] && next.kept == nil)
    // It was not saved yet, and the bot has added another file.
    var unsaved = DraftTyping(draft(with: [plan, map, plan], rev: 4))
    unsaved.goOn(from: kept)
    #expect(unsaved.filesLeft.count == 2 && unsaved.now.without == [plan])
  }

  /// Whoever gets a hidden copy stands in the editor as on the card, and can be taken off there.
  @Test func aHiddenCopyIsSeenAndChanged() throws {
    var body = draft()
    var mail = Samples.mail
    mail.bcc = ["kim@other.example"]
    body.target = .mail(mail)
    var typing = DraftTyping(body)
    #expect(typing.now.hidden == "kim@other.example")
    #expect(typing.target(of: body) == body.target)
    typing.now.hidden = ""
    #expect(typing.kept != nil)
    #expect(Addressed(typing.target(of: body)).hidden.isEmpty)
    // The bot adds one while the owner writes something else.
    var other = DraftTyping(body)
    other.now.text = "Friday is fine."
    mail.bcc.append("ann@firm.example")
    body.target = .mail(mail)
    other.meet(body)
    #expect(other.now.hidden == "kim@other.example, ann@firm.example")
  }

  /// A file that the bot adds meanwhile is there, and one that is saved as taken out needs no word any more.
  @Test func filesFollowTheCard() throws {
    let (plan, map) = (file("plan.pdf"), file("map.png", "b"))
    var typing = DraftTyping(draft(with: [plan]))
    typing.takeOut(plan)
    let kept = try #require(typing.kept)
    typing.meet(draft(with: [plan, map], rev: 4))
    #expect(typing.filesLeft == [map] && !typing.isBehind)

    var next = DraftTyping(draft(with: [plan, map], rev: 4))
    next.goOn(from: kept)
    #expect(next.filesLeft == [map], "it outlives an end of the app")

    typing.meet(draft(with: [map], rev: 5))
    #expect(typing.filesLeft == [map] && typing.now.without.isEmpty && typing.kept == nil)
    typing.meet(draft(with: [map, plan], rev: 6))
    #expect(typing.filesLeft == [map, plan], "added anew it is a new one")
  }

  @Test func aTextLosesItsFileAndKeepsItsPeople() throws {
    guard case .draft(let body) = Samples.textMessage(attachments: [file("plan.pdf")]) else {
      Issue.record("no draft")
      return
    }
    var typing = DraftTyping(body)
    typing.takeOut(file("plan.pdf"))
    let (before, after) = (Addressed(body.target), Addressed(typing.target(of: body)))
    #expect(after.attachments.isEmpty && !before.attachments.isEmpty && after.to == before.to)
  }

  /// Copied by hand, only the words are taken along, and the owner hears that before.
  @Test func copiedWordsSayThatTheFilesStay() {
    var body = draft(with: [file("plan.pdf")])
    body.canSend = .tooLarge
    #expect(byHand(.draft(body)).first?.confirm != nil)
    #expect(byHand(Samples.draft(canSend: .tooLarge)).first?.confirm == nil)
  }

  // MARK: By hand

  private func byHand(_ body: CardRecord.Body, _ status: CardStatus = CardStatus()) -> [CardAction]
  {
    DraftByHand.actions(samples.card(body), status)
  }

  @Test func onlyATextOfMessagesOpensThere() throws {
    let open = try #require(byHand(Samples.textMessage()).first)
    guard case .openInMessages(let rev) = open.effect else {
      Issue.record("it does something else")
      return
    }
    #expect(rev == 3 && open.style == .plain && open.confirm == nil)
    #expect(String(localized: open.title) == "Open in Messages")
    let copies = byHand(Samples.textMessage(), CardStatus(fillsInMessages: false))
    #expect(copies.map { String(localized: $0.title) } == ["Copy and open Messages"])
    // Files stay behind, and the owner hears that before it opens.
    let file = SignedAttachment(name: "plan.pdf", sha256: String(repeating: "a", count: 64))
    #expect(byHand(Samples.textMessage(attachments: [file])).first?.confirm != nil)
    // A mail, and a text of a daemon that does not say which service it is.
    #expect(byHand(Samples.draft()).isEmpty && byHand(Samples.textMessage(byHand: nil)).isEmpty)
  }

  /// The other services have no hand-off: the words go along, with their signature, and the draft stays as it is.
  @Test func whatCannotBeOpenedIsCopied() throws {
    let copied = { (body: CardRecord.Body) -> String? in
      guard case .copy(let words)? = byHand(body).first?.effect else { return nil }
      return words
    }
    #expect(copied(Samples.textMessage(byHand: .copy)) == "Running ten minutes late, sorry.")
    for why in [
      CanSend.copyOnly, .unsupported, .replyWindow, .outOfScope, .noRight, .switchedOff, .tooLarge,
    ] {
      #expect(copied(Samples.draft("Hello.", canSend: why)) == "Hello.", "\(why)")
      #expect(byHand(Samples.draft(canSend: why)).first?.style == .main)
    }
    for later in [CanSend.ok, .hostLocked, .permissionMissing] {
      #expect(byHand(Samples.draft(canSend: later)).isEmpty, "\(later)")
    }
    var signed = draft("Hello.")
    signed.canSend = .copyOnly
    signed.lint = .object(["signature": .string("Robin Vale")])
    #expect(copied(.draft(signed)) == "Hello.\n\nRobin Vale")
    signed.withSignature = false
    #expect(copied(.draft(signed)) == "Hello.")
  }

  /// While it is open in Messages only the two answers are there, and after it went nothing.
  @Test func nothingOpensASecondTime() throws {
    let handoff = Handoff(id: "hnd_1", deviceId: "dev_2", state: .open, at: 1)
    let catalog = Catalog(registrations)
    let ids = { (body: CardRecord.Body, status: CardStatus) in
      catalog.actions(samples.card(body), status).map(\.id)
    }
    #expect(
      ids(Samples.textMessage(state: .handedOff, handoff: handoff), CardStatus())
        == ["reported_sent", "not_sent"])
    #expect(ids(Samples.textMessage(), CardStatus()).contains("handoff"))
    #expect(!ids(Samples.textMessage(), CardStatus(state: .resolved)).contains("handoff"))
    #expect(!ids(Samples.textMessage(), CardStatus(outbox: .queued)).contains("handoff"))
    for state in [DraftState.sending, .sent, .discarded, .expired] {
      #expect(byHand(Samples.textMessage(), CardStatus(draft: state)).isEmpty, "\(state)")
    }
  }

  /// Two accounts of one service look the same by their name, and a number says nothing.
  @Test func aMailShowsTheAddressItGoesFrom() throws {
    var body = draft()
    body.accountName = "Gmail"
    #expect(try model(body).from == "me@example.com")
    var mail = Samples.mail
    mail.from = MailFrom(address: "sam@acorn.example", name: "Sam Acorn")
    body.target = .mail(mail)
    #expect(try model(body).from == "Sam Acorn\nsam@acorn.example")
    // One from before the Mac wrote it down.
    mail.from = nil
    body.target = .mail(mail)
    #expect(try model(body).from == "Gmail")
    body.accountName = nil
    #expect(try model(body).from == nil)
  }

  @Test func whatIsSignedNamesTheAddressToo() {
    var target = Samples.object(Samples.mail)
    #expect(ActionWords.account(target) == "me@example.com")
    #expect(ActionWords.fields(target).map(\.id).contains("from") == false)
    target["from"] = .object(["address": .string("a@acorn.example"), "more": .bool(true)])
    #expect(ActionWords.account(target) == Samples.mail.account)
    #expect(ActionWords.fields(target).map(\.id).contains("from"), "nothing of it is left out")
  }

  @Test func aDraftThatDidNotGoSaysWhy() {
    let said = { (body: CardRecord.Body) -> [String] in
      guard case .draft(let draft) = body else { return [] }
      #expect(DraftNotes.has(draft))
      return DraftNotes.saidByMac(draft)
    }
    let why = "It was not sent. The Mac was locked."
    let sign = "It holds characters that nobody can see (U+200B)."
    #expect(said(Samples.draft(flags: [], notSent: why, warnings: [sign])) == [why, sign])
    // One that older data brought back may have gone, and says so also when its time is over.
    let gone = "Xinu Bot was set back to older data, and this may have gone since those were saved."
    #expect(said(Samples.draft(state: .expired, flags: [], mayHaveGone: gone)) == [gone])
    #expect(said(Samples.draft()).isEmpty)
    let unknown = DraftNotes.words(DraftFlag.unknown("from_outside"))
    #expect(DraftNotes.words(DraftFlag.fromOutside) != unknown)
  }

  /// The grave ones come as warnings too, for an app that does not know facts. Here each of them stands once.
  @Test func whatIsKnownOfThePlaceIsSaidOnceInTheWordsOfTheApp() throws {
    guard case .draft(var body) = Samples.post() else { return }
    let facts = try #require(body.facts)
    #expect(
      facts.map(DraftFacts.words) == [
        "Calls everyone in #team with @channel", "2 people from other companies read #team",
        "First post from Xinu Bot in #team. Your bots may then draft and, after your approval, post there from now on",
        "14 other people read #team",
      ])
    #expect(facts.map { DraftFacts.isWarning($0.kind) } == [true, true, false, false])
    #expect(DraftNotes.saidByMac(body).isEmpty)
    body.warnings?.append("It holds characters that nobody can see (U+200B).")
    #expect(DraftNotes.saidByMac(body) == ["It holds characters that nobody can see (U+200B)."])

    func words(_ kind: DraftFactKind, _ count: Int?, _ place: String? = "#team") -> String {
      DraftFacts.words(DraftFact(kind: kind, text: "From the Mac.", count: count, place: place))
    }
    #expect(words(.otherCompany, nil) == "Another company shares #team")
    #expect(words(.otherCompany, 1) == "1 person from another company reads #team")
    #expect(words(.readers, 1) == "1 other person reads #team")
    // What this app does not know, or not in full, it says as the Mac does.
    #expect(words(.unknown("guests"), 2) == "From the Mac.")
    #expect(words(.readers, nil) == "From the Mac.")
    #expect(words(.firstPost, nil, nil) == "From the Mac.")
    #expect(DraftFacts.isWarning(.unknown("guests")))
  }

  // MARK: Send

  /// What "Send" on this card has the Mac freeze.
  private func asked(_ body: CardRecord.Body) throws -> (
    rev: Int, target: SendTarget, text: String, signature: String?
  ) {
    let actions = DraftSend.actions(samples.card(body), CardStatus())
    guard
      case .sign(.draft(_, let rev, let target, let text, let signature))? = actions.first?.effect
    else { throw CancellationError() }
    return (rev, target, text, signature)
  }

  @Test func sendAsksForWhatTheCardShows() throws {
    let block = "Robin Vale\nAlder Street 1"
    var sent = try asked(Samples.draft("Friday works.", rev: 4, signature: block))
    #expect(sent.rev == 4 && sent.text == "Friday works." && sent.signature == block)
    #expect(sent.target == .mail(Samples.mail))
    // The Mac cuts the ends off, so here they are cut before anything is compared.
    sent = try asked(Samples.draft("\u{FEFF}\n Friday works.\u{A0}\r\n\n"))
    #expect(sent.text == "Friday works." && sent.signature == nil)
    #expect(try asked(Samples.draft("\u{200B}Friday")).text == "\u{200B}Friday")
    guard case .draft(var without) = Samples.draft(signature: block) else { return }
    without.withSignature = false
    #expect(try asked(.draft(without)).signature == nil)
  }

  @Test func anApprovedSendDoesNotAskForAnotherSend() {
    func problem(_ details: JSONObject) -> String {
      let body = ErrorBody(
        code: .conflict, message: "draft conflict", retryable: false, details: details)
      return DraftSend.problem(DaemonError.refused(body))
    }
    #expect(
      problem(["rev": .integer(4), "why": .string("already_approved")])
        == "A message from this draft is already approved. It may be on its way.")
    #expect(
      problem(["rev": .integer(4)])
        == "This draft has changed. Look at it once more, and then send it.")
  }

  @Test func aFirstPostThatStandsIsSaidAndASecondTapSends() {
    let body = ErrorBody(
      code: .duplicateUnresolved, message: "it stands", retryable: false,
      details: ["stands": .string("https://x.com/sam/status/12")])
    #expect(
      DraftSend.problem(DaemonError.refused(body))
        == "The first post of this order is on X already, so this one was not sent. Tap Send again to post this one as well."
    )
  }

  @Test func aCopyThatMayHaveGoneIsSaidOnTheButton() {
    let copy = EarlierCopy(id: "act_1", state: "unconfirmed", at: 1)
    let words = { (body: CardRecord.Body) in
      DraftSend.actions(samples.card(body), CardStatus()).map { String(localized: $0.title) }
    }
    #expect(words(Samples.draft()) == ["Send"])
    #expect(words(Samples.draft(earlier: [copy])) == ["Send anyway"])
  }

  @Test func onlyTheCurrentEditorGoesToTheSheet() throws {
    let file = file("plan.pdf")
    var body = draft(with: [file])
    var typing = DraftTyping(body)
    typing.now.text = "  Friday works.\n"
    typing.now.to = "to@example.com"
    typing.now.copies = "copy@example.com"
    typing.now.hidden = "hidden@example.com"
    typing.now.subject = "  Friday  "
    typing.takeOut(file)
    let card = samples.card(.draft(body))
    let actions = typing.actions(card, CardStatus(), catalog: Catalog(registrations))
    guard case .sign(.draft(_, 3, .mail(let mail), let words, _))? = actions.first?.effect else {
      Issue.record("Missing editor request")
      return
    }
    #expect(words == "Friday works." && mail.subject == "Friday")
    #expect(mail.to == ["to@example.com"] && mail.cc == ["copy@example.com"])
    #expect(mail.bcc == ["hidden@example.com"] && mail.attachments.isEmpty)
    #expect(mail.from == Samples.mail.from)
    typing.now.text = "  "
    #expect(typing.actions(card, CardStatus(), catalog: Catalog(registrations)).isEmpty)
    body.canSend = .switchedOff
    typing.now.text = "Another try"
    let off = samples.card(.draft(body))
    #expect(typing.actions(off, CardStatus(), catalog: Catalog(registrations)).isEmpty)
  }

  @Test func theNextTapUsesTheNewSenderAndBlockWithMyWords() throws {
    var typing = DraftTyping(draft())
    typing.now.text = "My words"
    var from = Samples.mail
    from.from = MailFrom(address: "other@example.com")
    let card = samples.card(
      Samples.draft(
        "Updated", target: .mail(from), rev: 4, signature: "New block",
        warnings: ["Check the address."]))
    let next = try DraftModule.model(card).draft
    let catalog = Catalog(registrations)
    #expect(typing.actions(card, CardStatus(), catalog: catalog).isEmpty)
    typing.meet(next)
    let actions = typing.actions(card, CardStatus(), catalog: catalog)
    guard
      case .sign(.draft(_, 4, .mail(let mail), let text, let signature))? = actions.first?.effect
    else {
      Issue.record("No new prepare request")
      return
    }
    #expect(mail.from == from.from && text == "My words" && signature == "New block")
    #expect(DraftNotes.saidByMac(next) == ["Check the address."])
  }

  @Test func aReaderMayBeSpelledDifferentlyButCannotBecomeAHiddenCopy() {
    var mail = Samples.mail
    mail.to = ["Robin@EXAMPLE.COM", "robin@example.com"]
    mail.cc = []
    mail.bcc = []
    let robin = JSONValue.array([.string("robin@example.com")])
    let nobody = JSONValue.array([])
    let same = ["to": robin, "cc": nobody, "bcc": nobody]
    let moved = ["to": nobody, "cc": nobody, "bcc": robin]
    #expect(DraftTyping.sameReaders(.mail(mail), as: same))
    #expect(!DraftTyping.sameReaders(.mail(mail), as: moved))
  }

  @Test func noSendForAClosedGateOrAnUnsettledMessage() {
    for reason in [
      CanSend.switchedOff, .copyOnly, .unsupported, .tooLarge, .replyWindow, .noRight, .outOfScope,
      .unknown("future"),
    ] {
      #expect(DraftSend.actions(samples.card(Samples.draft(canSend: reason)), CardStatus()).isEmpty)
    }
    var mail = draft()
    mail.mayHaveGone = "It may have gone."
    #expect(String(localized: DraftSend.title(mail)) == "Send anyway")
    mail.settles = Settles(handoffId: "hnd_1")
    #expect(DraftSend.actions(samples.card(.draft(mail)), CardStatus()).isEmpty)
  }
}

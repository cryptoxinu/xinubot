import Foundation
import Look
import SwiftUI
import Testing
import XinuCardsTesting
import XinuDemo
import XinuProtocol
import XinuStore
import XinuSync

@testable import XinuCards
@testable import XinuFeatures

/// A post on X as its card shows it, and what can be tapped there (L44).
@MainActor @Suite struct DraftOnXTests {
  private let samples = Samples()
  private let catalog = Catalog(registrations)
  private let mara = XAnswered(postId: "12", author: "mara_lind", text: "When do you open?")

  private func draft(_ body: CardRecord.Body) throws -> DraftCard {
    try DraftModule.model(samples.card(body)).draft
  }
  private func actions(
    _ body: CardRecord.Body, _ status: CardStatus = CardStatus()
  ) -> [CardAction] {
    catalog.actions(samples.card(body), status)
  }
  private func titles(_ actions: [CardAction]) -> [String] {
    actions.map { String(localized: $0.title) }
  }

  @Test func aPostIsSentLikeAnyDraftAndNamesItsAccount() throws {
    let body = Samples.onX()
    let send = try #require(actions(body).first { $0.id == "send" })
    guard case .sign(.draft(_, _, .x(let target), let text, let signature)) = send.effect else {
      Issue.record("it does something else")
      return
    }
    #expect(text == "The garden opens on Friday." && signature == nil && target.replyTo == nil)
    #expect(!actions(body).contains { $0.id == "handoff" })
    #expect(try DraftModule.model(samples.card(body)).from == "@sam_acorn")
    #expect(Addressed(.x(target)).to.isEmpty)
  }

  @Test func changedWordsWaitForTheNewPriceBeforeSigning() throws {
    let plain = "At nine."
    let link = "At https://garden.org/a"
    for (before, after) in [(plain, link), (link, plain)] {
      let body = Samples.onX([before], price: before == link ? 200_000 : nil)
      var typing = DraftTyping(try draft(body))
      typing.now.text = after
      let card = samples.card(body)
      #expect(typing.actions(card, CardStatus(), catalog: catalog).isEmpty)
      var saved = try draft(Samples.onX([after], price: after == link ? 200_000 : nil))
      saved.rev += 1
      typing.meet(saved)
      let refreshed = samples.card(.draft(saved))
      let next = typing.actions(refreshed, CardStatus(), catalog: catalog)
      #expect(next.contains { $0.id == "send" })
    }
  }

  @Test func savingOnlyOuterSpacesNeedsNoNewRevision() throws {
    let body = Samples.onX(["At nine."])
    let original = try draft(body)
    var typing = DraftTyping(original)
    typing.now.text = "\u{FEFF} At nine.\u{A0}\r\n"
    #expect(typing.needsXReview(original))
    typing.submitting(rev: original.rev)
    #expect(typing.now.text == original.text)
    #expect(typing.kept == nil)
    let actions = typing.actions(samples.card(body), CardStatus(), catalog: catalog)
    #expect(actions.contains { $0.id == "send" })
  }

  @Test func aLinkWithANewlineWaitsForItsSavedEstimate() throws {
    let body = Samples.onX(["At nine."])
    let original = try draft(body)
    let link = "See https://garden.org/a"
    var typing = DraftTyping(original)
    typing.now.text = link + "\n"
    typing.submitting(rev: original.rev)
    #expect(typing.actions(samples.card(body), CardStatus(), catalog: catalog).isEmpty)
    var saved = try draft(Samples.onX([link], price: 200_000))
    saved.rev += 1
    let refreshed = samples.card(.draft(saved))
    var stillTyping = typing
    stillTyping.now.text += " More."
    stillTyping.meet(saved)
    #expect(stillTyping.now.text.hasSuffix(" More."))
    #expect(stillTyping.actions(refreshed, CardStatus(), catalog: catalog).isEmpty)
    typing.meet(saved)
    #expect(typing.now.text == link && !typing.isBehind)
    #expect(typing.kept == nil)
    let send = try #require(
      typing.actions(refreshed, CardStatus(), catalog: catalog).first { $0.id == "send" })
    guard case .sign(.draft(_, let rev, _, let text, _)) = send.effect else {
      Issue.record("Missing signed draft")
      return
    }
    #expect(rev == saved.rev && text == link)
  }

  @Test func revertingWhileSavingKeepsTheOriginalWordsUntilTheirEstimateReturns() throws {
    let plain = "At nine."
    let link = "See https://garden.org/a"
    for (before, after) in [(plain, link), (link, plain)] {
      var original = try draft(Samples.onX([before], price: before == link ? 200_000 : nil))
      var saved = try draft(Samples.onX([after], price: after == link ? 200_000 : nil))
      saved.rev = original.rev + 1
      var typing = DraftTyping(original)
      typing.now.text = after + "\n"
      typing.submitting(rev: original.rev)
      typing.now.text = before
      typing.meet(original)
      #expect(typing.needsXReview(original))
      #expect(
        typing.actions(samples.card(.draft(original)), CardStatus(), catalog: catalog).isEmpty)
      let kept = typing.kept
      typing.meet(saved)
      #expect(typing.now.text == before)
      #expect(typing.needsXReview(saved))
      #expect(typing.actions(samples.card(.draft(saved)), CardStatus(), catalog: catalog).isEmpty)
      var restored = DraftTyping(saved)
      restored.goOn(from: try #require(kept))
      #expect(restored.now.text == before && restored.needsXReview(saved))
      typing.submitting(rev: saved.rev)
      original.rev = saved.rev + 1
      typing.meet(original)
      #expect(typing.kept == nil && !typing.needsXReview(original))
      let actions = typing.actions(samples.card(.draft(original)), CardStatus(), catalog: catalog)
      let send = try #require(actions.first { $0.id == "send" })
      guard case .sign(.draft(_, let rev, _, let text, _)) = send.effect else {
        Issue.record("Missing signed draft")
        return
      }
      #expect(rev == original.rev && text == before)
    }
  }

  @Test func aBusySaveTapDoesNotCountAsARetry() async throws {
    let card = samples.card(Samples.onX(["At nine."]))
    let model = try DraftModule.model(card)
    let host = HarnessHost()
    let stage = Stage(host: host, catalog: catalog)
    var typing = DraftTyping(model.draft)
    typing.now.text = String(repeating: "x", count: 20_001)

    // Hold the first queue write open across the second tap.
    var release: CheckedContinuation<Void, Never>?
    host.whenQueuing = { await withCheckedContinuation { release = $0 } }
    let first = typing.saveOnX(model, CardStatus(), on: stage)
    host.whenQueuing = nil
    #expect(stage.busy.contains(card.id) && host.queued.isEmpty)
    let second = typing.saveOnX(model, CardStatus(), on: stage)
    await second?.value
    release?.resume()
    await first?.value
    #expect(host.queued.count == 1)

    let store = try Store(.memory, of: "one")
    let id = UUID()
    try await store.enqueue(try #require(host.queued.first), id: id, at: 1)
    typing.now.text = model.draft.text
    var reopened = DraftTyping(model.draft)
    reopened.goOn(from: try #require(typing.kept))
    try await store.settle(id.uuidString.lowercased(), .refused, error: .invalidArgument)
    var content = ThreadContent()
    content.outbox = try await store.outbox()
    let refused = Timeline.status(of: card, content, link: .live, canApprove: true, now: Date())
    #expect(refused.refusedEdit?.id == id.uuidString.lowercased())
    for editor in [typing, reopened] {
      #expect(editor.actions(card, CardStatus(), catalog: catalog).isEmpty)
      #expect(editor.afterRefusal(refused).kept == nil)
      #expect(editor.actions(card, refused, catalog: catalog).map(\.id) == ["send"])
    }
  }

  @Test func aConflictingRetryWaitsForTheFirstSavedPost() async throws {
    try await checkRefusedRetry(.conflict)
  }

  @Test func aRefusedRetryCannotClearAnEarlierAcceptedPost() async throws {
    // Validation can refuse the new words before the daemon checks the revision.
    try await checkRefusedRetry(.invalidArgument, words: String(repeating: "x", count: 20_001))
    try await checkRefusedRetry(.staleEpoch)
  }

  private func checkRefusedRetry(_ error: ErrorCode, words: String? = nil) async throws {
    let card = samples.card(Samples.onX(["At nine."]))
    let model = try DraftModule.model(card)
    let original = model.draft
    var saved = try draft(Samples.onX(["See https://garden.org/a"], price: 200_000))
    saved.rev = original.rev + 1
    let refreshed = samples.card(.draft(saved))
    let host = HarnessHost()
    let stage = Stage(host: host, catalog: catalog)
    let store = try Store(.memory, of: "one")
    var content = ThreadContent()
    var typing = DraftTyping(original)
    typing.now.text = saved.text
    await typing.saveOnX(model, CardStatus(), on: stage)?.value
    let accepted = UUID()
    try await store.enqueue(try #require(host.queued.first), id: accepted, at: 1)
    try await store.settle(accepted.uuidString.lowercased(), .accepted)
    content.outbox = try await store.outbox()
    #expect(content.outbox.isEmpty)

    // Save again before the accepted revision has reached this device.
    let gap = Timeline.status(of: card, content, link: .live, canApprove: true, now: Date())
    if let words { typing.now.text = words }
    await typing.saveOnX(model, gap, on: stage)?.value
    let retry = UUID()
    let request = try #require(host.queued.dropFirst().first)
    try await store.enqueue(request, id: retry, at: 2)
    var duringRetry = DraftTyping(original)
    duringRetry.goOn(from: try #require(typing.kept))
    try await store.settle(retry.uuidString.lowercased(), .refused, error: error)
    content.outbox = try await store.outbox()
    let refused = Timeline.status(of: card, content, link: .live, canApprove: true, now: Date())
    #expect(refused.refusedEdit?.id == retry.uuidString.lowercased())
    duringRetry.now.text = original.text
    #expect(duringRetry.actions(card, refused, catalog: catalog).isEmpty)
    typing = typing.afterRefusal(refused)
    typing.now.text = original.text
    #expect(typing.needsXReview(original))
    #expect(typing.actions(card, refused, catalog: catalog).isEmpty)
    let kept = try #require(typing.kept)
    var reopened = DraftTyping(original)
    reopened.goOn(from: kept)
    var typingDuringRead = DraftTyping(original)
    typingDuringRead.now.text = "Later."
    typingDuringRead.goOn(from: kept)
    #expect(typingDuringRead.now.text == "Later.")
    typingDuringRead.now.text = original.text
    for var editor in [
      typing, reopened.afterRefusal(refused), duringRetry.afterRefusal(refused), typingDuringRead,
    ] {
      #expect(editor.needsXReview(original))
      #expect(editor.actions(card, gap, catalog: catalog).isEmpty)
      editor.meet(saved)
      #expect(editor.now.text == original.text && editor.needsXReview(saved))
      #expect(!editor.isBehind && editor.actions(refreshed, refused, catalog: catalog).isEmpty)
      editor.now.text = saved.text
      #expect(editor.kept == nil && !editor.needsXReview(saved))
      #expect(editor.actions(refreshed, refused, catalog: catalog).map(\.id) == ["send"])
    }
    var later = DraftTyping(saved)
    later.goOn(from: kept)
    #expect(later.now.text == original.text && later.needsXReview(saved))
  }

  @Test(arguments: [false, true])
  func aSavedPostDuringRestoreIsNotAConflictingRewrite(revert: Bool) throws {
    let card = samples.card(Samples.onX(["At nine."]))
    let model = try DraftModule.model(card)
    var first = DraftTyping(model.draft)
    first.now.text = "Caf\u{E9}"
    let edit = first.edit(model, CardStatus())
    _ = try #require(edit)
    let kept = try #require(first.kept)
    let later = revert ? model.draft.text : "Still typing at Cafe\u{301}."

    // A rewrite that only differs from the submitted post in bytes is still somebody else's.
    for (words, conflict) in [(first.now.text, false), ("Cafe\u{301}", true)] {
      var next = try draft(Samples.onX([words]))
      next.rev = model.draft.rev + 1
      var readFirst = DraftTyping(model.draft)
      if revert { readFirst.now.text = "Changed my mind." }
      readFirst.now.text = later
      var cardFirst = readFirst
      readFirst.goOn(from: kept)
      readFirst.meet(next)
      cardFirst.meet(next)
      cardFirst.goOn(from: kept)
      let refreshed = samples.card(.draft(next))
      for var editor in [readFirst, cardFirst] {
        #expect(editor.now.text.utf8.elementsEqual(later.utf8))
        #expect(editor.isBehind == conflict)
        #expect(editor.actions(refreshed, CardStatus(), catalog: catalog).isEmpty)
        editor.now.text = words
        #expect(editor.kept == nil && !editor.needsXReview(next))
      }
      // Typing begun on the updated card cannot conflict with that update.
      var beganLater = DraftTyping(model.draft)
      beganLater.meet(next)
      beganLater.now.text = later
      beganLater.goOn(from: kept)
      #expect(!beganLater.isBehind && beganLater.now.text.utf8.elementsEqual(later.utf8))
    }
  }

  @Test func aRewriteAfterTheSavedPostStillConflictsDuringRestore() throws {
    let original = try draft(Samples.onX(["At nine."]))
    var saved = try draft(Samples.onX(["At ten."]))
    saved.rev = original.rev + 1
    var first = DraftTyping(original)
    first.now.text = saved.text
    first.submitting(rev: original.rev)
    let kept = try #require(first.kept)
    var rewritten = original
    rewritten.rev = saved.rev + 1
    let typed = "At Cafe\u{301}."

    for readFirst in [true, false] {
      var editor = DraftTyping(original)
      editor.now.text = typed
      if readFirst { editor.goOn(from: kept) }
      editor.meet(saved)
      editor.meet(rewritten)
      if !readFirst { editor.goOn(from: kept) }
      #expect(editor.isBehind)
      #expect(editor.now.text.utf8.elementsEqual(typed.utf8))
      #expect(editor.needsXReview(rewritten))
    }
  }

  @Test func typingAfterAMatchingPostDuringRestoreDoesNotCreateAConflict() throws {
    let original = try draft(Samples.onX(["At nine."]))
    var first = DraftTyping(original)
    first.now.text = "At ten."
    first.submitting(rev: original.rev)
    let kept = try #require(first.kept)
    var matching = try draft(Samples.onX(["At Caf\u{E9}."]))
    matching.rev = original.rev + 1
    let later = "At Cafe\u{301}."

    for readFirst in [true, false] {
      var editor = DraftTyping(original)
      editor.now.text = matching.text
      if readFirst { editor.goOn(from: kept) }
      editor.meet(matching)
      editor.now.text = later
      if !readFirst { editor.goOn(from: kept) }
      #expect(!editor.isBehind)
      #expect(editor.now.text.utf8.elementsEqual(later.utf8))
      #expect(editor.needsXReview(matching))
    }
  }

  @Test(arguments: [true, false])
  func aMatchingPostFollowsLaterRevisionsUntilTheOwnerTypesAgain(readFirst: Bool) throws {
    let original = try draft(Samples.onX(["At nine."]))
    var first = DraftTyping(original)
    first.now.text = "At ten."
    first.submitting(rev: original.rev)
    let kept = try #require(first.kept)
    var matching = try draft(Samples.onX(["At Caf\u{E9}."]))
    matching.rev = original.rev + 1
    var latest = try draft(Samples.onX(["At Cafe\u{301} at noon."]))
    latest.rev = matching.rev + 1
    let card = samples.card(.draft(latest))

    var following = DraftTyping(original)
    following.now.text = matching.text
    if readFirst { following.goOn(from: kept) }
    following.meet(matching)
    var edited = following
    let typed = "At Cafe\u{301}."
    edited.now.text = typed
    following.meet(latest)
    edited.meet(latest)
    if !readFirst {
      following.goOn(from: kept)
      edited.goOn(from: kept)
    }

    #expect(following.now.text.utf8.elementsEqual(latest.text.utf8))
    #expect(!following.isBehind && !following.needsXReview(latest))
    #expect(following.kept == nil && !following.isChanged(latest))
    #expect(following.actions(card, CardStatus(), catalog: catalog).map(\.id) == ["send"])
    #expect(edited.now.text.utf8.elementsEqual(typed.utf8))
    #expect(edited.isBehind && edited.needsXReview(latest))
    #expect(edited.actions(card, CardStatus(), catalog: catalog).isEmpty)
  }

  @Test func returningToTheOriginalWordsDuringRestoreIsStillAnEdit() throws {
    let card = samples.card(Samples.onX(["Caf\u{E9}"]))
    let model = try DraftModule.model(card)
    let original = model.draft
    var saved = try draft(Samples.onX(["See https://garden.org/a"], price: 200_000))
    saved.rev = original.rev + 1
    var first = DraftTyping(original)
    first.now.text = saved.text
    let edit = first.edit(model, CardStatus())
    _ = try #require(edit)
    let kept = try #require(first.kept)

    for interim in ["Later.", "Cafe\u{301}"] {
      var typing = DraftTyping(original)
      typing.now.text = interim
      typing.now.text = original.text
      var earlyCard = typing
      earlyCard.meet(saved)
      earlyCard.goOn(from: kept)
      typing.goOn(from: kept)
      #expect(typing.now.text.utf8.elementsEqual(original.text.utf8))
      #expect(typing.needsXReview(original))
      #expect(typing.actions(card, CardStatus(), catalog: catalog).isEmpty)
      var reopened = DraftTyping(original)
      reopened.goOn(from: try #require(typing.kept))
      typing.meet(saved)
      reopened.meet(saved)
      let refreshed = samples.card(.draft(saved))
      for editor in [typing, reopened, earlyCard] {
        #expect(editor.now.text.utf8.elementsEqual(original.text.utf8))
        #expect(editor.needsXReview(saved) && !editor.isBehind)
        #expect(editor.actions(refreshed, CardStatus(), catalog: catalog).isEmpty)
      }
    }
  }

  @Test func reopeningKeepsTheExactBytesOfAnUnsubmittedPost() throws {
    let original = try draft(Samples.onX(["Caf\u{E9}"]))
    let edited = "Cafe\u{301}"
    var typing = DraftTyping(original)
    typing.now.text = edited
    let kept = try #require(typing.kept)
    var reopened = DraftTyping(original)
    reopened.goOn(from: kept)
    #expect(reopened.now.text.utf8.elementsEqual(edited.utf8))
    #expect(reopened.needsXReview(original) && reopened.isChanged(original))
    let card = samples.card(.draft(original))
    #expect(reopened.actions(card, CardStatus(), catalog: catalog).isEmpty)

    // An older half-written post must not replace a byte-only edit made during the read.
    var older = DraftTyping(original)
    older.now.text = "Earlier."
    typing.goOn(from: try #require(older.kept))
    #expect(typing.now.text.utf8.elementsEqual(edited.utf8))
    var changed = try draft(Samples.onX(["New words."]))
    changed.rev = original.rev + 1
    // A card update during the read is not typing.
    var untouched = DraftTyping(original)
    untouched.meet(changed)
    untouched.goOn(from: kept)
    #expect(untouched.isBehind && untouched.now.text.utf8.elementsEqual(edited.utf8))
    reopened.meet(changed)
    #expect(reopened.isBehind && reopened.now.text.utf8.elementsEqual(edited.utf8))
  }

  @Test func refusedEditRestoresSavedActionsEvenAfterReopening() async throws {
    let link = "See https://garden.org/a"
    // The daemon rejects edit text over 20,000 UTF-16 units. The X post limit only warns.
    let tooLong = String(repeating: "x", count: 20_001)
    for (body, action) in [
      (Samples.onX([link], price: 200_000), "send"),
      (Samples.onX(replyTo: mara, canSend: .copyOnly, byHand: .x), "handoff"),
      (Samples.onX(canSend: .copyOnly, byHand: .copy), "copy_text"),
    ] {
      let original = try draft(body)
      let card = samples.card(body)
      let host = HarnessHost()
      let stage = Stage(host: host, catalog: catalog)
      let store = try Store(.memory, of: "one")
      var typing = DraftTyping(original)
      typing.now.text = tooLong
      let model = try DraftModule.model(card)
      let effect = typing.edit(model, CardStatus())
      let edit = try #require(effect)
      await stage.perform(edit, card: card)
      let request = try #require(host.queued.first)
      let id = UUID()
      try await store.enqueue(request, id: id, at: 1)
      var content = ThreadContent()
      content.outbox = try await store.outbox()
      let pending = Timeline.status(of: card, content, link: .live, canApprove: true, now: Date())
      typing.now.text = original.text
      #expect(typing.actions(card, pending, catalog: catalog).isEmpty)
      let kept = try #require(typing.kept)
      try await store.settle(id.uuidString.lowercased(), .refused, error: .invalidArgument)
      content.outbox = try await store.outbox()
      let refused = Timeline.status(of: card, content, link: .live, canApprove: true, now: Date())
      #expect(refused.outbox == .refused)
      var expired = refused
      expired.draft = .expired
      #expect(typing.actions(card, expired, catalog: catalog).isEmpty)
      var reopened = DraftTyping(original)
      reopened.goOn(from: kept)
      for editor in [typing, reopened] {
        #expect(editor.actions(card, CardStatus(), catalog: catalog).isEmpty)
        #expect(editor.actions(card, refused, catalog: catalog).map(\.id) == [action])
        let cleared = editor.afterRefusal(refused)
        #expect(!cleared.needsXReview(original) && cleared.kept == nil)
        var changed = editor
        changed.now.text = "Later words."
        #expect(changed.actions(card, refused, catalog: catalog).isEmpty)
        var again = DraftTyping(original)
        again.goOn(from: try #require(changed.afterRefusal(refused).kept))
        #expect(again.now.text == "Later words." && again.needsXReview(original))
        again.now.text = original.text
        #expect(again.kept == nil)
        again.now.text = tooLong
        _ = again.edit(model, refused)
        again.now.text = original.text
        #expect(again.afterRefusal(refused).needsXReview(original))
        #expect(again.actions(card, refused, catalog: catalog).isEmpty)
      }
    }
  }

  @Test func anAddressOnlyReplyConfirmsTheExactPost() async throws {
    var reply = try draft(Samples.onX(replyTo: mara, canSend: .copyOnly, byHand: .x))
    reply.x?.answers = nil
    let body = CardRecord.Body.draft(reply)
    let action = try #require(actions(body).first { $0.id == "handoff" })
    let question = try #require(action.confirm)
    #expect(String(localized: question).contains("https://x.com/i/status/12"))
    let host = HarnessHost()
    let stage = Stage(host: host, catalog: catalog)
    await stage.perform(action.effect, card: samples.card(body))
    guard case .object(let tap)? = host.sentNow.first?.body["answer"] else {
      Issue.record("No handoff request")
      return
    }
    #expect(tap["reviewedPostId"] == .string("12"))
    #expect(tap["rev"] == .integer(3))
  }

  /// X lets no program do it: the page opens with a tap and nothing is sent from here.
  @Test func whatOnlyTheOwnerCanDoOpensThere() throws {
    let answer = Samples.onX(replyTo: mara, canSend: .copyOnly, byHand: .x)
    let open = try #require(actions(answer).first { $0.id == "handoff" })
    guard case .openOnX(let rev) = open.effect else {
      Issue.record("it does something else")
      return
    }
    #expect(open.confirm == nil)
    #expect(rev == 3 && open.style == .main && titles([open]) == ["Open in X"])
    #expect(!actions(answer).contains { ["send", "copy_text"].contains($0.id) })
    #expect(DraftWay.way(try draft(answer), CardStatus(), actions(answer)) == .x)
    #expect(DraftNotes.words(.copyOnly, on: .x) != DraftNotes.words(.copyOnly))
    // No words go along with these two, and there is a button all the same.
    for (act, words) in [
      (XByHand(follow: "mara_lind"), "Follow @mara_lind"),
      (XByHand(like: "12"), "Like the post 12"),
    ] {
      let body = Samples.onX([""], act: act, canSend: .copyOnly, byHand: .x)
      #expect(actions(body).map(\.id).contains("handoff"))
      #expect(!actions(body).map(\.id).contains("send"))
      #expect(XWords.act(act) == words)
    }
  }

  /// There is no "Send anyway" and no "Check again": the owner looks at X, and says it.
  @Test func aPostInDoubtAsksOnlyWhetherItIsThere() throws {
    let action = "act_01JZ0000000000000000000001"
    for body in [
      Samples.onX(state: .sending, action: action, settles: Settles(actionId: action)),
      Samples.onX(settles: Settles(actionId: action)),
    ] {
      let all = actions(body)
      #expect(all.map(\.id) == ["confirmed", "failed"])
      #expect(titles(all) == ["It is there", "It is not there"])
      let after = try #require(AfterSend(draft(body), CardStatus()))
      #expect(after.title(at: .now, by: .post).contains("may be on X"))
      #expect(after.line(thisDevice: nil, by: .post)?.contains("Look at X") == true)
    }
    let handoff = Handoff(id: "hnd_1", deviceId: "dev_1", state: .open, at: 1)
    let open = Samples.onX(state: .handedOff, handoff: handoff, byHand: .x)
    #expect(actions(open).map(\.id) == ["reported_sent", "not_sent"])
    let after = try #require(AfterSend(draft(open), CardStatus()))
    #expect(after.title(at: .now, place: "on My iPhone", by: .post) == "Open in X on My iPhone")
    let follow = Samples.onX(
      [""], act: XByHand(follow: "mara_lind"), state: .handedOff, handoff: handoff, byHand: .x)
    #expect(titles(actions(follow)) == ["I did it", "Not done"])
  }

  @Test func afterARestoreTheLookIsTheOnlyWayOn() throws {
    for way in [nil, ByHand.x] {
      let body = Samples.onX(mustLook: true, byHand: way)
      let ids = actions(body).map(\.id)
      #expect(ids.contains(DraftXLook.id) && !ids.contains("send") && !ids.contains("handoff"))
      let look = try #require(actions(body).first { $0.id == DraftXLook.id })
      guard case .open(XLookSurface.id, let parameters) = look.effect else {
        Issue.record("it opens something else")
        return
      }
      #expect(parameters == ["account": "acc_01JZ0000000000000000000009"])
      #expect(DraftWay.way(try draft(body), CardStatus(), actions(body)) == nil)
    }
    #expect(!actions(Samples.onX()).map(\.id).contains(DraftXLook.id))
    let place = NoticePlace(
      place: .connectionSheet, values: ["service": .string("x"), "account": .string("acc_1")])
    guard case .open(XLookSurface.id, ["account": "acc_1"])? = NoticeModule.way(to: place) else {
      Issue.record("the notice leads elsewhere")
      return
    }
    let connect = NoticePlace(place: .connectionSheet, values: ["service": .string("x")])
    guard case .open(ConnectionsSurface.id, _)? = NoticeModule.way(to: connect) else {
      Issue.record("the offer leads elsewhere")
      return
    }
  }

  @Test func eachPostSaysWhatBecameOfIt() throws {
    let body = Samples.onX(
      ["One", "Two", "Three", "Four"],
      states: [.stands, .refused, .unknown("unknown"), .waits])
    let posts = try #require(draft(body).x).posts
    let said = posts.map { XWords.state($0, hasBegun: true).map { String(localized: $0) } }
    #expect(
      said == ["It is on X", "X did not take it", "Nobody knows whether it is on X", "Waits"])
    #expect(XWords.state(posts[3], hasBegun: false) == nil)
    var long = posts[0]
    long.length = 281
    #expect(XWords.isTooLong(long) && !XWords.isTooLong(posts[0]))
    #expect(XWords.length(long) == "281 characters")
    #expect(XWords.length(posts[0]).hasSuffix(" of 280"))
    #expect(XWords.leads(XLink(text: "t.example/a", host: "shop.example")).contains("shop.example"))
  }

  @Test func whatIsSignedIsNamedInPlainWords() throws {
    func content(_ change: (inout XTarget) -> Void) throws -> ActionContent {
      var target = XTarget(account: "acc_1", attachments: [])
      change(&target)
      var content = samples.action()
      (content.tool, content.operation) = ("draft_message", "send")
      content.target = Samples.object(target)
      return content
    }
    let post = try content { _ in }
    #expect(ActionWords.question(post) == "Post on X?" && ActionWords.act(post) == "Post")
    #expect(ActionWords.fields(post).isEmpty)
    let answer = try content { $0.replyTo = XReplyTo(postId: "12", author: "mara_lind") }
    #expect(ActionWords.question(answer) == "Answer this post on X?")
    #expect(ActionWords.fields(answer).map(\.value) == ["@mara_lind, the post 12"])
    let correction = try content { $0.edits = "34" }
    #expect(ActionWords.question(correction) == "Correct this post on X?")
    #expect(ActionWords.fields(correction).map(\.value) == ["34"])
  }

  // MARK: The look

  private func looking(
    _ host: HarnessHost, _ looked: Bool = false, reviewId: String? = "review-a"
  ) throws {
    let answer = XLookedAnswer(
      epoch: 2, looked: looked,
      posts: [XNewestPost(postId: "9", text: "Hello", url: "https://x.com/a/status/9")],
      drafts: looked
        ? []
        : ["drf_1", "drf_2"].enumerated().map {
          XOpenDraft(draftId: $1, rev: $0 + 4, text: $1, at: 1)
        },
      url: "https://x.com/a", reviewId: reviewId)
    host.answer = try JSONDecoder().decode(JSONValue.self, from: JSONEncoder().encode(answer))
  }

  #if os(macOS)
    @Test func matchingRepliesNameThePostBeforeTheOwnerMarksOne() async throws {
      let (demo, workspace) = try await open(.empty)
      let other = XAnswered(postId: "13", author: mara.author, text: "And on Sunday?")
      let text = "At noon.\u{200B}"
      let texts = [text]
      await demo.daemon.turn {
        $0.newestOnX = [
          XNewestPost(
            postId: "15", text: text, url: "https://x.com/a/status/15", replyToPostId: "13")
        ]
      }
      let bodies = [
        Samples.onX(texts, replyTo: mara), Samples.onX(texts, replyTo: other),
        Samples.onX(texts, was: XAnswered(postId: "14", author: "sam_acorn", text: "At one.")),
        Samples.onX(texts), Samples.onX(texts),
      ]
      for (index, body) in bodies.enumerated() {
        var item = try draft(body)
        item.draftId = "drf_\(index)"
        await demo.daemon.add(card: samples.card(.draft(item), id: "crd_\(index)"))
      }
      let model = XLookModel(
        account: "acc_01JZ0000000000000000000009", stage: Stage(host: workspace, catalog: catalog))
      await model.load()
      let words = Heard(XLookContent(model: model)).words
      let heading = try #require(words.firstIndex { $0.contains("Drafts to check") })
      let recent = words[..<heading].filter { $0.contains(MarkedText.legible(text)) }
      #expect(recent.count == 1 && recent.first?.contains("Reply to post 13") == true)
      #expect(model.there.isEmpty)
      let rows = words[heading...].filter { $0.contains(MarkedText.legible(text)) }
      let drafts = try #require(model.seen?.drafts)
      let destinations = [
        "Reply to @mara_lind on post 12", "Reply to @mara_lind on post 13",
        "Edit of post 14", "New post", "New post",
      ]
      #expect(rows.count == destinations.count)
      #expect(!words.joined().contains(mara.text) && !words.joined().contains(other.text))
      for (index, row) in rows.enumerated() {
        #expect(row.contains("Draft \(index + 1)") && row.contains("Revision 3"))
        #expect(!row.contains("drf_"))
      }
      for (row, draft) in zip(rows, drafts) {
        let time = Date(millis: draft.at).formatted(date: .abbreviated, time: .standard)
        #expect(row.contains(time))
      }
      for (row, destination) in zip(rows, destinations) {
        #expect(row.contains(destination))
      }
      model.mark("drf_1")
      await model.areRight()
      let cards = await demo.daemon.cards
      #expect(cards.filter { $0.state == .resolved }.map(\.id) == ["crd_1"])
    }

    @Test func recentPostsWithoutAValidReplyTargetStillReadNormally() async throws {
      let host = HarnessHost()
      let answer = XLookedAnswer(
        epoch: 2, looked: false,
        posts: [
          XNewestPost(postId: "9", text: "Older post", url: "https://x.com/a/status/9"),
          XNewestPost(
            postId: "8", text: "Another post", url: "https://x.com/a/status/8",
            replyToPostId: "13 extra"),
        ], drafts: [], url: "https://x.com/a")
      host.answer = try JSONDecoder().decode(JSONValue.self, from: JSONEncoder().encode(answer))
      let model = XLookModel(account: "acc_1", stage: Stage(host: host, catalog: catalog))
      await model.load()
      let words = Heard(XLookContent(model: model)).words.joined(separator: "\n")
      #expect(words.contains("Older post") && words.contains("Another post"))
      #expect(!words.contains("Reply to") && !words.contains("13 extra"))
    }

    @Test func theLookSeparatesRecentPostsFromDraftsBeforeConfirmation() async throws {
      let host = HarnessHost()
      let model = XLookModel(account: "acc_1", stage: Stage(host: host, catalog: catalog))
      try looking(host)
      await model.load()
      func heard() -> String { Heard(XLookContent(model: model)).words.joined(separator: "\n") }
      let first = heard()
      let recent = try #require(first.range(of: "Recent posts on X"))
      let post = try #require(first.range(of: "Hello"))
      let drafts = try #require(first.range(of: "Drafts to check"))
      #expect(recent.upperBound <= post.lowerBound && post.upperBound <= drafts.lowerBound)
      #expect(first[..<recent.lowerBound].contains("X account @a"))
      var rest = first[drafts.upperBound...]
      #expect(rest.contains("Destination unavailable") && !rest.contains("New post"))
      for part in ["drf_1", "Revision 4", "drf_2", "Revision 5"] {
        let match = try #require(rest.range(of: part))
        rest = rest[match.upperBound...]
      }
      #expect(first.contains("0 of 2 marked as posted"))
      #expect(first.contains("Confirm review"))
      #expect(first.contains("This lifts the restore pause for this account only."))
      #expect(first.contains("It doesn’t publish a draft."))
      model.mark("drf_2")
      #expect(heard().contains("1 of 2 marked as posted"))
      model.mark("drf_1")
      #expect(heard().contains("2 of 2 marked as posted"))
      #expect(host.sentNow.count == 1)
    }

    @Test func twoReviewsWithoutDraftsNameTheirOwnAccountsEvenAtTheSameHomePage() async throws {
      let host = HarnessHost()
      let answer = XLookedAnswer(
        epoch: 2, looked: false, drafts: [], url: "https://x.com")
      host.answer = try JSONDecoder().decode(JSONValue.self, from: JSONEncoder().encode(answer))
      for (account, other) in [("acc_1", "acc_2"), ("acc_2", "acc_1")] {
        let model = XLookModel(account: account, stage: Stage(host: host, catalog: catalog))
        await model.load()
        let words = Heard(XLookContent(model: model)).words.joined(separator: "\n")
        let name = try #require(words.range(of: "X account \(account)"))
        let confirm = try #require(words.range(of: "Confirm review"))
        #expect(name.upperBound <= confirm.lowerBound)
        #expect(!words.contains(other) && !words.contains("Drafts to check"))
        #expect(host.sentNow.last?.route == "POST /accounts/\(account)/x-looked")
      }
      #expect(host.tries == 2)
    }

    @Test func theReviewIsForOneAccountEvenWithoutDrafts() async throws {
      let host = HarnessHost()
      let model = XLookModel(account: "acc_1", stage: Stage(host: host, catalog: catalog))
      let answer = XLookedAnswer(
        epoch: 2, looked: false, posts: [], drafts: [], url: "https://x.com/a",
        reviewId: "review-a")
      host.answer = try JSONDecoder().decode(JSONValue.self, from: JSONEncoder().encode(answer))
      await model.load()
      func heard() -> String { Heard(XLookContent(model: model)).words.joined(separator: "\n") }
      let first = heard()
      #expect(first.contains("This lifts the restore pause for this account only."))
      #expect(first.contains("It doesn’t publish a draft."))
      #expect(first.contains("Confirm review"))
      #expect(!first.contains("Drafts to check"))
      try looking(host, true)
      await model.areRight()
      let right: JSONValue = .object([
        "epoch": .integer(2), "there": .array([]), "reviewId": .string("review-a"),
      ])
      #expect(host.sentNow.last?.body["right"] == right)
      #expect(heard().contains("You’ve already reviewed this account."))
    }
  #endif

  @Test func theOwnerLooksOnceAndNamesWhatStandsThere() async throws {
    let host = HarnessHost()
    let stage = Stage(host: host, catalog: catalog)
    stage.surface = SurfaceRoute(surface: XLookSurface.id, parameters: ["account": "acc_1"])
    let model = XLookModel(account: "acc_1", stage: stage)
    try looking(host)
    await model.load()
    await model.load()
    #expect(host.sentNow.map(\.route) == ["POST /accounts/acc_1/x-looked"], "each look can cost")
    #expect(host.sentNow[0].body["right"] == nil && model.seen?.posts?.count == 1)
    model.mark("drf_1")
    model.mark("drf_2")
    model.mark("drf_1")
    try looking(host, true)
    await model.areRight()
    #expect(
      host.sentNow.last?.body["right"]
        == .object([
          "epoch": .integer(2), "there": .array([.string("drf_2")]), "revs": .array([.integer(5)]),
          "reviewId": .string("review-a"),
        ]))
    #expect(stage.surface == nil && model.problem == nil)
  }

  // The older review page also passes this refusal through Workspace and Words.problem.
  @Test(arguments: [false, true])
  func anOlderReviewAsksForAnUpdateInsteadOfReportingAnEdit(marked: Bool) async throws {
    let (demo, workspace) = try await open(.empty)
    let body = Samples.onX(mustLook: true)
    await demo.daemon.add(card: samples.card(body))
    let account = "acc_01JZ0000000000000000000009"
    let model = XLookModel(account: account, stage: Stage(host: workspace, catalog: catalog))
    await model.load()
    let shown = try #require(model.seen?.drafts.first)
    if marked { model.mark(shown.draftId) }
    await demo.daemon.turn {
      $0.refusals["/accounts/\(account)/x-looked"] = ErrorBody(
        code: .clientTooOld, message: "the request failed", retryable: false)
    }
    await model.areRight()
    #expect(model.problem == "This app and your bot’s computer have to be updated first.")
    #expect(model.seen == nil && model.there.isEmpty)
  }

  @Test func aPageWithoutAnIdentityCannotConfirmEvenAnEmptySelection() async throws {
    let host = HarnessHost()
    let model = XLookModel(account: "acc_1", stage: Stage(host: host, catalog: catalog))
    try looking(host, reviewId: nil)
    await model.load()
    await model.areRight()
    await model.load()
    #expect(host.tries == 1 && model.problem?.contains("Update") == true)
  }

  @Test func aConfirmationForAnotherIdentityLeavesTheReviewOpen() async throws {
    let host = HarnessHost()
    let stage = Stage(host: host, catalog: catalog)
    let route = SurfaceRoute(surface: XLookSurface.id, parameters: ["account": "acc_1"])
    stage.surface = route
    let model = XLookModel(account: "acc_1", stage: stage)
    try looking(host)
    await model.load()
    model.mark("drf_1")
    try looking(host, true, reviewId: "review-b")
    await model.areRight()
    await model.load()
    #expect(host.tries == 2 && model.seen == nil && model.there.isEmpty)
    #expect(stage.surface == route && model.problem != nil)
  }

  @Test func aMarkedDraftWithoutARevisionCannotBeConfirmed() async throws {
    let host = HarnessHost()
    let model = XLookModel(account: "acc_1", stage: Stage(host: host, catalog: catalog))
    let answer = XLookedAnswer(
      epoch: 2, looked: false, drafts: [XOpenDraft(draftId: "drf_1", text: "Hello", at: 1)],
      url: "https://x.com/a", reviewId: "review-a")
    host.answer = try JSONDecoder().decode(JSONValue.self, from: JSONEncoder().encode(answer))
    await model.load()
    model.mark("drf_1")
    await model.areRight()
    #expect(host.tries == 1 && model.problem != nil && model.there == ["drf_1"])
  }

  @Test func aFollowKeepsItsOwnButtonAfterOneReviewAcrossTwoSheets() async throws {
    let (demo, workspace) = try await open(.empty)
    let body = Samples.onX(
      [""], act: XByHand(follow: "mara_lind"), mustLook: true, canSend: .copyOnly, byHand: .x)
    let card = samples.card(body)
    await demo.daemon.add(card: card)
    let account = "acc_01JZ0000000000000000000009"
    let first = XLookModel(account: account, stage: Stage(host: workspace, catalog: catalog))
    let other = XLookModel(account: account, stage: Stage(host: workspace, catalog: catalog))
    await first.load()
    await other.load()
    #expect(first.seen?.drafts.isEmpty == true && other.seen?.looked == false)
    await first.areRight()
    #expect(first.seen?.looked == true)
    await other.areRight()
    #expect(other.seen == nil && other.problem != nil)
    let current = try #require(await demo.daemon.cards.first { $0.id == card.id })
    #expect(current.state == .open && actions(current.body).map(\.id).contains("handoff"))
  }

  @Test func aChangedDraftNeedsAnotherLookBeforeItCanBeMarked() async throws {
    let (demo, workspace) = try await open(.empty)
    let body = Samples.onX(mustLook: true)
    let card = samples.card(body)
    let original = try draft(body)
    await demo.daemon.add(card: card)
    let model = XLookModel(
      account: "acc_01JZ0000000000000000000009", stage: Stage(host: workspace, catalog: catalog))
    await model.load()
    #expect(model.seen?.drafts.first?.rev == original.rev)
    model.mark(original.draftId)
    await demo.daemon.update(card.id) {
      guard case .draft(var draft) = $0.body else { return }
      draft.text = "Now on Saturday."
      draft.rev += 1
      $0.body = .draft(draft)
    }
    await model.areRight()
    #expect(model.there.isEmpty && model.problem != nil && model.seen == nil)
    await model.areRight()
    let paused = try #require(await demo.daemon.cards.first { $0.id == card.id })
    #expect(paused.state == .open && actions(paused.body).map(\.id).contains(DraftXLook.id))
    await model.refresh()
    #expect(model.there.isEmpty && model.problem == nil)
    #expect(model.seen?.drafts.first?.text == "Now on Saturday.")
    #expect(model.seen?.drafts.first?.rev == original.rev + 1)
    let waiting = await demo.daemon.cards.first { $0.id == card.id }
    #expect(waiting?.state == .open)
    await model.areRight()
    let cards = await demo.daemon.cards
    let current = try #require(cards.first { $0.id == card.id })
    #expect(current.state == .open)
    #expect(actions(current.body).map(\.id).contains("send"))
    #expect(!actions(current.body).map(\.id).contains(DraftXLook.id))
  }

  @Test func aConflictWaitsForTheOwnerBeforeReadingXAgain() async throws {
    let host = HarnessHost()
    let model = XLookModel(account: "acc_1", stage: Stage(host: host, catalog: catalog))
    try looking(host)
    await model.load()
    model.mark("drf_1")
    host.refusal = DaemonError.refused(
      ErrorBody(code: .conflict, message: "internal words", retryable: false))
    await model.areRight()
    host.refusal = nil
    #expect(host.tries == 2, "One read and one refused confirmation")
    #expect(model.seen == nil && model.there.isEmpty && model.problem != nil)
    model.mark("drf_1")
    await model.areRight()
    host.link = .connecting
    await model.load()
    host.link = .live
    await model.load()
    #expect(host.tries == 2 && model.there.isEmpty)
    #if os(macOS)
      let words = Heard(XLookContent(model: model)).words.joined(separator: "\n")
      #expect(words.contains("Check the account and latest drafts"))
      #expect(words.contains("X may charge for reading posts again."))
      #expect(words.contains("Refresh posts and drafts"))
      #expect(!words.contains("Confirm review") && !words.contains("drf_1"))
    #endif
    host.link = .noInternet
    await model.refresh()
    #expect(host.tries == 2)
    host.link = .live
    await model.refresh()
    await model.load()
    await model.refresh()
    #expect(host.tries == 3 && host.sentNow.count == 2)
    #expect(host.sentNow.last?.body["right"] == nil)
    #expect(model.problem == nil && model.there.isEmpty && model.seen?.drafts.count == 2)
    model.mark("drf_2")
    try looking(host, true)
    await model.areRight()
    #expect(host.tries == 4 && model.seen?.looked == true)
    #expect(
      host.sentNow.last?.body["right"]
        == .object([
          "epoch": .integer(2), "there": .array([.string("drf_2")]), "revs": .array([.integer(5)]),
          "reviewId": .string("review-a"),
        ]))
  }

  @Test func aCancelledReadDoesNotRepeatWhenTheLinkReturns() async throws {
    let host = HarnessHost()
    let model = XLookModel(account: "acc_1", stage: Stage(host: host, catalog: catalog))
    host.link = .connecting
    await model.load()
    #expect(host.tries == 0)
    host.link = .live
    host.failure = CancellationError()
    await model.load()
    host.failure = nil
    try looking(host)
    await model.load()
    #expect(host.tries == 1 && model.seen == nil && model.problem != nil)
  }

  /// Another restore came in between, so nothing counts until the owner asks to read again.
  @Test func aLookAtOlderDataCountsForNothing() async throws {
    let host = HarnessHost()
    let stage = Stage(host: host, catalog: catalog)
    let route = SurfaceRoute(surface: XLookSurface.id, parameters: ["account": "acc_1"])
    stage.surface = route
    let model = XLookModel(account: "acc_1", stage: stage)
    try looking(host)
    await model.load()
    model.mark("drf_1")
    host.refusal = DaemonError.refused(
      ErrorBody(code: .staleEpoch, message: "internal words", retryable: false))
    await model.areRight()
    #expect(model.there.isEmpty && model.problem != nil && stage.surface == route)
    host.refusal = nil
    await model.load()
    await model.areRight()
    #expect(host.tries == 2 && model.seen == nil && stage.surface == route)
  }

  // MARK: Pictures

  nonisolated private static let sizes: [DynamicTypeSize] =
    Size.target == Size.touch ? [.large, .accessibility5] : [.large]

  private func expectAlike(_ view: some View, _ name: String, _ size: DynamicTypeSize) {
    let problems = LookPicture.check(
      view.foregroundStyle(Tint.ink).padding(Space.l),
      "\(name)-\(size == .large ? "usual" : "largest")", size: size)
    #expect(problems.isEmpty, "\(problems.joined(separator: "\n"))")
  }

  @Test(arguments: Self.sizes) func theLookIsDrawn(size: DynamicTypeSize) async throws {
    let host = HarnessHost()
    let reply = "Bring boots, the lower path is wet."
    let answer = XLookedAnswer(
      epoch: 2, looked: false,
      posts: [
        XNewestPost(
          postId: "9", text: reply, url: "https://x.com/a/status/9", replyToPostId: "13"),
        XNewestPost(postId: "8", text: "The roses are cut.", url: "https://x.com/a/status/8"),
      ],
      drafts: [
        XOpenDraft(
          draftId: "drf_0", rev: 1, text: reply, at: 1_770_000_000_000,
          replyTo: XReplyTo(postId: "12", author: "mara_lind")),
        XOpenDraft(
          draftId: "drf_1", rev: 1, text: reply, at: 1_770_000_060_000,
          replyTo: XReplyTo(postId: "13", author: "mara_lind")),
      ],
      url: "https://x.com/a")
    host.answer = try JSONDecoder().decode(JSONValue.self, from: JSONEncoder().encode(answer))
    let model = XLookModel(account: "acc_1", stage: Stage(host: host, catalog: catalog))
    await model.load()
    model.mark("drf_1")
    expectAlike(XLookContent(model: model), "x-look", size)
  }

  private func signingPage(_ posts: [String]) async throws -> some View {
    let (demo, workspace) = try await open(.empty)
    var body = Samples.onX(posts)
    if case .draft(var draft) = body {
      draft.noGrant = .public
      body = .draft(draft)
    }
    let card = samples.card(body)
    await demo.daemon.turn { $0.keepsDraftsQuiet = true }
    await demo.daemon.add(card: card)
    let shown = try draft(body)
    let request = SigningRequest.draft(
      draftId: shown.draftId, rev: shown.rev, target: shown.target, text: shown.text)
    let model = SigningModel(SigningItem(request: request, card: card), workspace: workspace) {}
    await model.load()
    return VStack(alignment: .leading, spacing: 0) {
      SigningPage(
        model: model, stage: Stage(host: workspace, catalog: catalog), workspace: workspace,
        bots: [])
    }
  }

  #if os(macOS)
    @Test func hiddenCharactersAreNamedWhenTheSeriesIsRead() async throws {
      let page = try await signingPage(["First.", "Meet at the gate\u{200B}house."])
      let words = Heard(page).words.joined(separator: "\n")
      #expect(words.contains("Meet at the gate[zero-width space]house."))
      #expect(!words.contains("\u{200B}"))
    }
  #endif

  /// The sheet shows each post by itself and says why it asks, whatever the owner set for what is public.
  @Test(arguments: Self.sizes) func theSheetOfASeriesIsDrawn(size: DynamicTypeSize) async throws {
    let page = try await signingPage([
      "The garden opens on Friday.", "Bring boots, the lower path is wet.",
    ])
    #if os(macOS)
      let words = Heard(page).words.joined(separator: "\n")
      #expect(words.contains("Everybody can read a post on X, so you see each one before it goes"))
      var rest = words[...]
      for part in [
        "Post 1 of 2", "The garden opens on Friday.",
        "Post 2 of 2", "Bring boots, the lower path is wet.",
      ] {
        let match = try #require(rest.range(of: part))
        rest = rest[match.upperBound...]
      }
    #endif
    expectAlike(page, "x-sheet", size)
  }
}

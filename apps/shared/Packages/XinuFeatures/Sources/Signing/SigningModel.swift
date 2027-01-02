import Foundation
import Observation
import SwiftUI
import XinuCards
import XinuCompat
import XinuProtocol
import XinuSigning
import XinuStore
import XinuSync
import XinuVerify

/// What the signing sheet shows and what a tap on it does. Everything it shows comes from a body whose hash was
/// checked on this device.
@MainActor @Observable
final class SigningModel {
  enum Content {
    case loading
    case textOrder(TextWorkCard, TextWorkTerms)
    case decision(VerifiedApproval, differences: [DraftDifference])
    /// `leftOut`: so many are for an address that looks like another. Those are never allowed for longer.
    case renewal([GrantRenewal], leftOut: Int = 0)
    /// `leftOut`: so many sheets have a new term for such an address.
    case mandate([VerifiedOffer], leftOut: Int = 0)
    /// One form, line by line.
    case errand(VerifiedErrand)
    /// One call to a business.
    case call(VerifiedCall)
    /// Amounts of money that are signed together.
    case limits([OwnerLimit])
    /// `words` says in sentences what the exact text of the change says. `connector` is the same text, cut into what it
    /// says of a connector and its tools. Only that text is signed.
    case owner(
      OwnerBody, change: String?, words: [String] = [], connector: ChangeText? = nil)
    /// It was signed. What another program needs to start it is told once, so the sheet stays until it is closed.
    case keys([HookKey])
    /// Nothing can be signed. The sheet says why.
    case refused(String)
  }

  let item: SigningItem
  /// What the sheet shows. While this device may have missed a removal, a text that no card watches over is not there.
  var content: Content { isHeldBack ? .loading : shown }
  private var shown: Content = .loading
  /// Parse a large folder once, when its bytes have been checked.
  private(set) var newBot: NewBotText?
  /// The verified copy stays on the sheet through signing, even if the connection goes away.
  private(set) var botPicture: Image?
  private(set) var isSigning = false
  private(set) var isDone = false
  /// Another number is being drawn. What is shown until then is not signed.
  private(set) var isDrawing = false
  /// Why the last try did not go through.
  private(set) var problem: String?
  /// What there is to know after it was taken. The sheet stays until the owner has read it.
  private(set) var note: String?
  /// How much each limit on the sheet allows until now, where the Mac could say it. It is not signed.
  private(set) var before: [String: Int] = [:]
  /// The end of what is shown now was on screen.
  private(set) var wasReadToTheEnd = false
  /// Goes up with everything that is new to read. The end of the sheet is a new one with it, so it has to come on
  /// screen again, however short the sheet is.
  private(set) var reading = 0
  var end: String { "end \(reading)" }
  var choice: ApprovalDecision = .once {
    didSet { if choice != oldValue { startAgain() } }
  }
  private(set) var covering: Set<GrantSwitch> = []
  /// The uses of this item after this one need no question either. It is off until the owner turns it on.
  var allowsUsesAfter = false
  /// What has a tick on the sheet and lost it: permissions that end on their date, automations that wait.
  private(set) var leftOut: Set<String> = []
  /// The same for each new term of the sheets.
  private var termsCover: [String: Set<GrantSwitch>] = [:]
  /// Addresses in it whose letters can pass for others.
  private(set) var strange: [StrangeAddress] = []
  /// Those that the owner looked at and called right, for as long as this sheet is open.
  private var passed: Set<StrangeAddress> = []
  /// The owner looks at what a permission leaves out, to let some of it in.
  private(set) var changesLimits = false
  /// For an approval that this device cannot sign.
  let handOver: HandOver?
  /// The card had its answer first from another device.
  private(set) var answered: CardRecord?
  /// The answer from there may have let something begin that can still be stopped.
  private(set) var canStop = false
  private(set) var isStopping = false

  @ObservationIgnored private let workspace: Workspace
  @ObservationIgnored private let close: () -> Void
  /// Nothing goes on before the owner has read what a restore changed. This brings them to it.
  @ObservationIgnored private let readRestore: () -> Void
  /// The card as it is shown, and as the store has it now.
  @ObservationIgnored private(set) var card: CardRecord?
  @ObservationIgnored private var newest: SigningCard?
  /// What gets signed is read from the Mac, and there was no way to it.
  @ObservationIgnored private var waitsForLink = false
  /// Since when the window of the sheet is in front. A click counts only when that is half a second (L35, rule 21).
  @ObservationIgnored private var front = Front.always
  @ObservationIgnored var uptime: @MainActor () -> ContinuousClock.Instant = { .now }

  private enum Front {
    /// A phone shows nothing but this app.
    case always
    case since(ContinuousClock.Instant)
    case behind
  }

  /// What the change of the rules on this sheet asks for, to write it down again when the rules moved on.
  @ObservationIgnored private var items: [JSONValue]?
  /// Up to which removal the words on the sheet are clean.
  @ObservationIgnored private var purges = 0
  @ObservationIgnored private var isReading = false
  /// It was written down again, so the card that it came from says nothing about it any more.
  @ObservationIgnored private var isPutDownAnew = false

  init(
    _ item: SigningItem, workspace: Workspace, close: @escaping () -> Void,
    readRestore: @escaping () -> Void = {}
  ) {
    self.item = item
    self.workspace = workspace
    self.close = close
    self.readRestore = readRestore
    card = item.card
    if case .renewal(let card) = item.request { self.card = card }
    if case .decision = item.request, let card = item.card, !workspace.isTryOut {
      handOver = HandOver(card.id, workspace: workspace)
    } else {
      handOver = nil
    }
    if case .draft = item.request, item.card != nil { draftProgress = .waiting }
  }

  // MARK: Words that no card watches over

  /// What can change around the sheet while it is open.
  struct Around: Equatable {
    let purges: Int
    let jumps: Int
    let routines: Int
    let isSigning: Bool
  }
  var around: Around {
    Around(
      purges: workspace.purges, jumps: workspace.jumps, routines: workspace.news.automations,
      isSigning: isSigning)
  }

  /// A card goes with its words, and the sheet with the card. These were read from the Mac or brought along by a page,
  /// and nobody takes them from the sheet.
  private var hasOwnWords: Bool {
    switch item.request {
    // The version of the app is no word of the owner's, and it goes also to a Mac that this device cannot follow.
    case .owner(.rollback): false
    case .owner(.automation), .owner(.policy): true
    default: card == nil
    }
  }

  private var isHeldBack: Bool {
    guard workspace.isUnsure, hasOwnWords else { return false }
    switch shown {
    case .keys, .refused: return false
    default: return true
    }
  }

  /// Not while the face is asked: what is signed then is what was shown. `isStillAsked` looks once more after it.
  func lookAgain() async {
    guard hasOwnWords, !isSigning else { return }
    switch shown {
    // The keys are told once and are the words of nobody.
    case .loading, .keys, .refused: return
    default: break
    }
    guard workspace.purges == purges else { return letGo() }
    guard !isDone, case .owner(.automation(let automation), _, let words, _) = shown else { return }
    do {
      let now = try await lines(of: automation)
      guard !isSigning, !isDone, !Task.isCancelled else { return }
      guard workspace.purges == purges else { return letGo() }
      guard let now else { return refuse(Self.changedRoutine) }
      // The same version, and another says who works for it or what it costs. That is read again.
      if now != words { show(.owner(.automation(automation), change: nil, words: now)) }
    } catch {
      // Without an answer nothing is known to have changed. Before anything is signed it is read once more.
    }
  }

  private func letGo() {
    guard !isDone else { return close() }
    (botPicture, before, items, problem) = (nil, [:], nil, nil)
    refuse(Self.removed)
  }

  static let removed =
    "Something was removed from your Mac, or it came back from a backup, while this was open. Nothing was signed. Open it again if you still want it."
  static let changedRoutine =
    "This has changed since you opened it, or it was answered already. Nothing was signed. Open it again to see how it is now."

  // MARK: In front

  /// The Mac says it for its window. A phone never does.
  func isInFront(_ yes: Bool) { front = yes ? .since(uptime()) : .behind }

  /// What another program brought under the pointer a moment ago was not meant.
  private var isMeant: Bool {
    switch front {
    case .always: true
    case .since(let start): start.duration(to: uptime()) >= .milliseconds(500)
    case .behind: false
    }
  }

  /// Runs while the sheet is open. What it shows changes and ends with its card.
  func run() async {
    await load()
    guard let card else { return }
    for await now in workspace.store.observeSigningCard(card.id, proposal: draftProposal) {
      newest = now
      follow()
      await nameAnswer()
    }
  }

  /// Runs beside `run`. Whether the act that another device allowed can still be stopped.
  func watchAnswer() async {
    guard let card = answered, card.resolvedBy != workspace.deviceId, let run = card.runId,
      case .approval(let body) = card.body
    else { return }
    for await can in workspace.store.observeStop(of: body.actionId, run: run) { canStop = can }
  }

  /// The run ends as with Stop in its talk.
  func stopRun() async {
    guard canStop, !isStopping, let card = answered, let run = card.runId else { return }
    isStopping = true
    do {
      try await workspace.cancel(run: run, in: card.threadId)
      close()
    } catch {
      isStopping = false
      problem = Words.problem(error)
    }
  }

  /// The devices are asked for the name, and until they say it, it is "another device".
  private func nameAnswer() async {
    guard let card = answered, let device = card.resolvedBy, device != workspace.deviceId,
      case .refused = content, let name = await workspace.name(of: device)
    else { return }
    refuse(Self.answer(card, by: name, workspace))
  }

  private static func answer(_ card: CardRecord, by name: String?, _ workspace: Workspace)
    -> String
  {
    guard let device = card.resolvedBy else {
      return "This was answered already, or it is no longer asked."
    }
    let place =
      device == workspace.deviceId
      ? "on this \(Compat.deviceWord)" : name.map { "on “\($0)”" } ?? "on another device"
    let time = card.resolvedAt.map {
      " " + Words.at(Date(millis: $0), now: workspace.now())
    }
    return "This was answered \(place)\(time ?? "")."
  }

  /// Follow the action returned by this Send, even while the card still names the previous one.
  private var draftProposal: ActionId? {
    guard case .draft = item.request else { return nil }
    return approval?.actionId
  }

  /// What the owner ordered in the open app is signed without the sheet, over the same checks. They have read none of
  /// it here, so anything that they could not have known when they ordered leaves it to the card.
  func signOrdered(while isOpen: @escaping () -> Bool) async -> Bool {
    stillOpen = isOpen
    defer { stillOpen = { true } }
    guard isOpen(), isAsOrdered else { return false }
    wasReadToTheEnd = true
    await sign()
    return isDone
  }

  /// Nil while the Mac still makes it ready.
  var orderedIsReady: Bool? {
    switch content {
    case .loading: nil
    case .decision: waitsForDraft ? nil : true
    default: false
    }
  }

  private var isAsOrdered: Bool {
    guard orderedIsReady == true, case .decision(_, differences: []) = content, choice == .once,
      let approval, strange.isEmpty,
      approval.earlier.isEmpty, approval.mayHaveGone == nil, draft?.mayHaveGone == nil,
      !approval.draftFacts.contains(where: { DraftFacts.isWarning($0.kind) })
    else { return false }
    let news: [DraftFlag] = [.youReplied, .threadMoved, .otherDraft]
    return !approval.draftFlags.contains(where: news.contains)
  }

  @ObservationIgnored private var stillOpen: () -> Bool = { true }

  /// Asked once more between the face and the outbox.
  private func isStillAsked() async throws -> Bool {
    guard stillOpen() else { return false }
    if hasOwnWords {
      guard workspace.isClean(purges) else { return false }
      if case .owner(.automation(let automation), _, let words, _) = shown {
        let now = try await lines(of: automation)
        guard now == words, workspace.isClean(purges) else { return false }
      }
    }
    guard let card, !isPutDownAnew else { return true }
    let latest = try await workspace.store.signingCard(card.id, proposal: draftProposal)
    newest = latest
    guard let now = latest.card, now.state == .open else { return false }
    if case .draft = item.request {
      return progress(of: now, in: latest) == .prepared
    }
    return isShown(now)
  }

  private func isShown(_ now: CardRecord) -> Bool {
    now.body == card?.body && now.runId == card?.runId
  }

  /// Prepare can save the edit and attach the action in separate card updates. Only the latter
  /// lets the owner sign. The store can also show it in one step.
  enum DraftProgress: Equatable {
    case waiting, saved, prepared, withdrawn
    case review(DraftFlag)
  }
  private(set) var draftProgress: DraftProgress?
  private var waitsForDraft: Bool { draftProgress != nil && draftProgress != .prepared }
  @ObservationIgnored private var preparing = false
  @ObservationIgnored private var snapshotAtPrepare: Int?

  private func progress(of card: CardRecord, in latest: SigningCard) -> DraftProgress? {
    guard case .draft(let id, let rev, _, let text, let signature) = item.request,
      let original = draft, original.draftId == id, original.rev == rev,
      case .draft(let now) = card.body, now.draftId == id, card.runId == item.card?.runId,
      DraftSend.isOffered(now, CardStatus()), let approval,
      now.withSignature == original.withSignature
    else { return nil }
    let block = now.withSignature ? DraftSend.signature(now.lint) : nil
    guard block.map({ Data($0.utf8) }) == signature.map({ Data($0.utf8) }) else { return nil }

    let open = now.state == .open && now.actionId == nil
    let prepared = now.state == .prepared && now.actionId == approval.actionId
    if prepared || open {
      for flag in [DraftFlag.otherDraft, .youReplied, .threadMoved] {
        // Saving the edit can carry a warning from the editor until the action is attached.
        // A different writer on a reopened card still needs review, even if sync skipped the action.
        if open, waitsForDraft, original.flags.contains(flag),
          (now.notes ?? []).filter({ $0.flag == flag })
            == (original.notes ?? []).filter({ $0.flag == flag })
        {
          continue
        }
        let newFlag = now.flags.contains(flag) && !approval.draftFlags.contains(flag)
        let newNote = (now.notes ?? []).contains {
          $0.flag == flag && !approval.draftNotes.contains($0)
        }
        if newFlag || newNote { return .review(flag) }
      }
    }
    // A snapshot contains every open card but drops the supersession events. An intermediate
    // edit and its preparation commit together, so the snapshot must name this exact proposal.
    if latest.superseded || (open && draftProgress == .prepared)
      || (!prepared && latest.snapshotGeneration != snapshotAtPrepare)
    {
      return .withdrawn
    }

    if draftProgress == .waiting, now.rev == rev,
      now.target == original.target, now.text.utf8.elementsEqual(original.text.utf8)
    {
      // A repeat first refreshes the thread on the previous proposal, then takes it back.
      // Neither update can stand in for the action returned by this Send.
      if open { return .waiting }
      if original.state == .prepared, let previous = original.actionId,
        previous != approval.actionId
      {
        var refreshed = original
        refreshed.flags = now.flags
        refreshed.notes = now.notes
        // What is stated of the place is of this moment too, and the sheet shows it as the approval has it.
        refreshed.facts = now.facts
        refreshed.warnings = now.warnings
        refreshed.recipients = now.recipients
        // A competing draft also rules out sending under a grant on the previous proposal.
        if original.grantMaySend, original.noGrant == nil, now.flags.contains(.otherDraft) {
          refreshed.grantMaySend = false
          refreshed.noGrant = .otherDraft
        }
        if now == refreshed { return .waiting }
      }
    }
    guard now.text.utf8.elementsEqual(text.utf8),
      (try? workspace.json(now.target)) == .object(approval.content.target)
    else { return nil }
    let edited = !original.text.utf8.elementsEqual(text.utf8) || original.target != now.target
    guard edited ? (rev < Int.max && now.rev == rev + 1) : now.rev == rev else { return nil }
    if prepared, case .x = now.target {
      guard !edited, let terms = now.x, let reviewed = original.x,
        terms.priceMicro == reviewed.priceMicro
      else { return nil }
    }
    if prepared { return .prepared }
    if waitsForDraft, open { return .saved }
    return nil
  }

  /// Not while the face is asked: what is signed then is what was shown.
  private func follow() {
    guard !isSigning, !isDone, !isPutDownAnew, let newest else { return }
    guard let now = newest.card, now.state == .open else {
      guard let now = newest.card, now.state == .resolved else {
        return refuse("This was answered already, or it is no longer asked.")
      }
      answered = now
      return refuse(Self.answer(now, by: nil, workspace))
    }
    guard card != nil,
      newest.superseded || newest.snapshotGeneration != snapshotAtPrepare || !isShown(now)
    else { return }
    card = now
    switch item.request {
    case .textOrder: break
    case .decision:
      do {
        let approval = try verify(now)
        show(.decision(approval, differences: []))
        if !approval.choices.contains(choice) { choice = .once }
      } catch { refuse(Words.problem(error)) }
    case .renewal: showRenewal(now)
    case .limits(let limits): show(.limits(limits))
    // The text of a change of the rules is the one of its digest, whatever becomes of a card.
    case .owner(.policy), .owner(.automation): break
    case .owner(let body):
      let change = change(of: body)?.diff
      // A mirror update must not replace a pending picture check or a refusal with plain text.
      if let change, NewBotText.begins(change) { break }
      show(.owner(body, change: change))
    case .purge(let purge, _): show(.owner(.purge(purge), change: nil))
    case .planLeave(let leave, _): show(.owner(.planLeave(leave), change: nil))
    case .device(let code): show(.owner(code.asked, change: nil))
    case .mandate:
      do { showMandate(try verify(mandates: now)) } catch { refuse(Words.problem(error)) }
    case .errand:
      do { show(.errand(try verify(errand: now))) } catch { refuse(Words.problem(error)) }
    case .call:
      do { show(.call(try verify(call: now))) } catch { refuse(Words.problem(error)) }
    case .draft:
      guard approval != nil else { return }
      guard let progress = progress(of: now, in: newest) else {
        return refuse("The draft was changed or sent in the meantime.")
      }
      draftProgress = progress
      if progress == .withdrawn {
        return refuse(
          "This send is no longer available. Close this sheet and check the draft again.")
      }
      if case .review(let flag) = progress {
        let warning = String(localized: DraftNotes.words(flag))
        refuse("\(warning). Close this sheet and check the draft again.")
      }
    }
  }

  private func show(_ new: Content, bot: NewBotText? = nil) {
    newBot = bot
    shown = new
    termsCover = [:]
    if case .mandate(let sheets, _) = new {
      for sheet in sheets { termsCover.merge(sheet.covered) { first, _ in first } }
    }
    if case .errand(let errand) = new { termsCover = errand.offer.covered }
    strange = Self.strange(in: new)
    if !strange.isEmpty { choice = .once }
    startAgain()
  }

  private static func strange(in content: Content) -> [StrangeAddress] {
    switch content {
    case .textOrder(_, let terms):
      StrangeAddress.all(in: terms.destinations.flatMap(\.participants).joined(separator: "\n"))
    case .decision(let approval, _):
      StrangeAddress.all(in: approval.content, payload: approval.payloadText)
    case .owner(_, let change, _, _): change.map(StrangeAddress.all(in:)) ?? []
    case .errand(let errand): StrangeAddress.all(in: errand.record)
    case .call(let call): StrangeAddress.all(in: call.sheet.facts.page)
    // Those of a renewal and of the sheets are left out before they are shown.
    case .loading, .renewal, .mandate, .limits, .keys, .refused: []
    }
  }

  /// A warning stands in the place of the sheet, and there is no way to sign.
  var isStopped: Bool { !isHeldBack && !passed.isSuperset(of: strange) }

  /// "Go on, the address is right": leads back to the sheet, for this once.
  func insist() {
    passed.formUnion(strange)
    startAgain()
  }

  private func refuse(_ why: String) { show(.refused(why)) }

  private func showRenewal(_ card: CardRecord) {
    guard case .grantRenewal(let body) = card.body, card.createdBy == .engine else {
      return refuse("This card did not come from Xinu Bot itself.")
    }
    // "Always" is never offered for a look-alike, so it is not renewed for one either.
    let plain = body.grants.filter { StrangeAddress.all(in: $0.body.subject).isEmpty }
    guard !plain.isEmpty || body.grants.isEmpty else {
      return refuse(
        "The address of this permission has letters that can pass for others. Such a permission is not renewed. It ends on its date."
      )
    }
    show(.renewal(plain, leftOut: body.grants.count - plain.count))
  }

  /// A new term would last, so a look at its address is not enough. One that was signed before stays as it was.
  private func showMandate(_ sheets: [VerifiedOffer]) {
    // Its number says nothing to a reader. The lines that it stands for are on the card of the form.
    guard !sheets.contains(where: { $0.fresh.contains { $0.grant.errand != nil } }) else {
      return refuse(
        "This is the permission for a form. Open the card of the form and read its lines.")
    }
    let plain = sheets.filter { sheet in
      sheet.fresh.allSatisfy { StrangeAddress.all(in: $0.grant.subject).isEmpty }
    }
    guard !plain.isEmpty || sheets.isEmpty else {
      return refuse(
        "An address on this sheet has letters that can pass for others. Such a permission is never given for good."
      )
    }
    show(.mandate(plain, leftOut: sheets.count - plain.count))
  }

  func load() async {
    guard case .loading = shown else { return }
    // A second call can come while the first one still reads, and its words are as old as that.
    guard !isReading else { return await read() }
    isReading = true
    let before = around
    purges = before.purges
    await read()
    isReading = false
    // What happened meanwhile found nothing on the sheet yet.
    if around != before { await lookAgain() }
  }

  private func read() async {
    await readLimits()
    switch item.request {
    case .textOrder(let card):
      guard workspace.textSigning?.canSign(card) == true else {
        return refuse("This order can’t be signed here.")
      }
      guard let terms = TextWorkTerms(card.order) else {
        return refuse("The words or recipients could not be verified. Open the order again.")
      }
      let order = Content.textOrder(card, terms)
      guard card.order.scope == .once || Self.strange(in: order).isEmpty else {
        return refuse(
          "An address has letters that can pass for others. You can only allow one text at a time to this address."
        )
      }
      show(order)
    case .decision(let approval, let decision):
      show(.decision(approval, differences: []))
      choice = strange.isEmpty && approval.choices.contains(decision) ? decision : .once
    case .renewal(let card): showRenewal(card)
    case .limits(let limits): show(.limits(limits))
    case .owner(.policy(let policy)): await showChange(policy)
    case .owner(.proposal(let proposal)) where card == nil: await showSuggestion(proposal)
    case .owner(.automation(let automation)): await showAutomations(automation)
    case .owner(let body):
      let card = change(of: body)
      await showOwner(body, change: card?.diff, blob: card?.diffBlob)
    case .purge(let purge, _): show(.owner(.purge(purge), change: nil))
    case .planLeave(let leave, _): show(.owner(.planLeave(leave), change: nil))
    case .device(let code): show(.owner(code.asked, change: nil))
    case .mandate(let sheets): showMandate(sheets)
    case .errand(let errand): show(.errand(errand))
    case .call(let call): show(.call(call))
    case .draft(let draft, let rev, let target, let text, let signature):
      guard !preparing else { return }
      preparing = true
      defer { preparing = false }
      do {
        // The mirror can be replaced before run() starts observing the returned proposal.
        if card != nil { snapshotAtPrepare = try await workspace.store.link().snapshotGeneration }
        let (approval, differences) = try await workspace.prepare(
          draft: draft, rev: rev, text: text, signature: signature, target: target)
        guard differences.allSatisfy({ $0 == .recipients || $0 == .copies }) else {
          return refuse(
            "This draft changed. Check the sender, subject and files, then tap Send again.")
        }
        let same =
          differences.isEmpty || DraftTyping.sameReaders(target, as: approval.content.target)
        show(.decision(approval, differences: same ? [] : differences))
      } catch { refuse(DraftSend.problem(error)) }
    }
  }

  private func readLimits() async {
    switch item.request {
    case .limits, .owner(.limit): break
    default: return
    }
    guard workspace.link.isLive, let usage: Usage = try? await workspace.load("/usage") else {
      return
    }
    before = Dictionary(
      usage.limits.map { ($0.key, $0.ceilingMicro) }, uniquingKeysWith: { one, _ in one })
  }

  /// A sheet can be open before the way to the Mac is, as at the start of the app. What it could not read it reads now.
  func linkChanged() async {
    guard waitsForLink, workspace.link.isLive else { return }
    waitsForLink = false
    await load()
  }

  /// The change that a suggestion makes, only when it is the one whose digest gets signed.
  private func change(of body: OwnerBody) -> ProposalCard? {
    guard case .proposal(let proposal) = body, case .proposal(let card)? = card?.body,
      sha256Hex(card.diff) == proposal.diffDigest
    else { return nil }
    if NewBotText.begins(card.diff) {
      guard card.proposalId == proposal.proposalId, case .proposal(let original)? = item.card?.body,
        original.diffBlob == card.diffBlob
      else { return nil }
    }
    return card
  }

  /// A change of the rules as the daemon has it now, only when its text is the one whose digest gets signed.
  private func showChange(_ policy: OwnerPolicy) async {
    let wasLive = workspace.link.isLive
    do {
      let all = try await workspace.policy().pending
      guard let change = all.first(where: { $0.pendingId == policy.pendingId }) else {
        return refuse("This was answered already, or it is no longer asked.")
      }
      guard change.says(policy.diffDigest) else {
        return refuse("The text of this change is not the one that would be signed.")
      }
      // Its version is the one that the daemon has for it now, and so are the automations that it names.
      items = change.items?.map {
        .object(["kind": .string($0.kind), "key": .string($0.key), "value": $0.value])
      }
      var body = policy
      body.policyVersion = change.policyVersion ?? policy.policyVersion
      body.automations = change.automations
      let text = ChangeText(change, digest: policy.diffDigest)
      let isConnector = text?.parts.contains { ConnectorKey($0.item) != nil } == true
      // Sentences that get signed are read there, and none stands beside them that is not.
      let words = isConnector || ChangeWords.saysItself(change.diff) ? [] : change.words ?? []
      show(
        .owner(
          .policy(body), change: change.diff, words: words, connector: isConnector ? text : nil))
    } catch {
      if await wasNotRead(error, wasLive: wasLive) { await showChange(policy) }
    }
  }

  /// One that the owner has just asked for on a page has no card here. Its text comes from the Mac.
  private func showSuggestion(_ proposal: OwnerProposal) async {
    let wasLive = workspace.link.isLive
    do {
      guard let asked = try await workspace.suggestion(proposal.proposalId) else {
        return refuse("This was answered already, or it is no longer asked.")
      }
      guard sha256Hex(asked.diff) == proposal.diffDigest else {
        return refuse("The text of this suggestion is not the one that would be signed.")
      }
      if (asked.kind == .bot || asked.kind == .recipe) && !NewBotText.begins(asked.diff) {
        return refuse("The whole change for this bot could not be verified.")
      }
      await showOwner(.proposal(proposal), change: asked.diff, blob: asked.diffBlob)
    } catch {
      if await wasNotRead(error, wasLive: wasLive) { await showSuggestion(proposal) }
    }
  }

  /// The signature stays on the summary. Its last line binds the file, including a cached copy.
  @concurrent nonisolated private static func wholeBot(
    _ summary: String, blob: Sha256, in workspace: Workspace
  ) async throws -> String {
    guard blob.wholeMatch(of: /[a-f0-9]{64}/) != nil,
      summary.hasSuffix(" bytes with the digest \(blob)\n")
    else { throw WorkspaceError.wrongBytes }
    let bytes = try await workspace.blob(blob)
    guard sha256Hex(bytes) == blob, let whole = String(validating: bytes, as: UTF8.self) else {
      throw WorkspaceError.wrongBytes
    }

    // Match shortOfNew and linesOfFiles too. Added lines always start with +, so even a note
    // containing a diff cannot introduce a file boundary here.
    let parts = whole.components(separatedBy: "\n--- /dev/null\n+++ ")
    guard let head = parts.first, parts.count > 1 else { throw WorkspaceError.wrongBytes }
    let files = parts.dropFirst()
    let mostFiles = 200
    var expected = head + "\n"
    for file in files.prefix(mostFiles) {
      let lines = file.unicodeScalars.split(separator: "\n")
      guard let path = lines.first else { throw WorkspaceError.wrongBytes }
      let added = lines.dropFirst().count { $0.first == "+" }
      expected += "\(Substring(path)): \(added) lines added, 0 taken out\n"
    }
    if files.count > mostFiles { expected += "and \(files.count - mostFiles) more files\n" }
    expected += "\nThe whole text is a file of \(bytes.count) bytes with the digest \(blob)\n"
    guard summary.utf8.elementsEqual(expected.utf8) else { throw WorkspaceError.wrongBytes }
    return whole
  }

  /// A proposal opened from a talk and one opened by the maker show the same verified bytes.
  private func showOwner(_ body: OwnerBody, change: String?, blob: Sha256?) async {
    guard case .proposal = body, let change, NewBotText.begins(change) else {
      return show(.owner(body, change: change))
    }
    var wasLive = workspace.link.isLive
    var message = "The whole change for this bot could not be verified."
    do {
      let whole: String
      if let blob {
        whole = try await Self.wholeBot(change, blob: blob, in: workspace)
        guard case .loading = shown else { return }
      } else {
        whole = change
      }
      let bot = NewBotText(whole)
      guard bot != nil || NewBotText.isJobOnlyImport(whole) else {
        return refuse("The bot’s picture could not be verified.")
      }
      if let digest = bot?.picture {
        wasLive = workspace.link.isLive
        message = "The bot’s picture is unavailable. Try opening this again."
        let picture = try await BotPicture.image(digest, in: workspace)
        guard case .loading = shown else { return }
        botPicture = picture
      }
      show(.owner(body, change: whole), bot: bot)
    } catch {
      guard case .loading = shown else { return }
      if await wasNotRead(error, wasLive: wasLive, message: message) { await load() }
    }
  }

  /// Everything that each version does, as the Mac says it. Only the number of exactly that version is signed.
  private func showAutomations(_ automation: OwnerAutomation) async {
    let wasLive = workspace.link.isLive
    do {
      guard let words = try await lines(of: automation) else {
        return refuse("This was answered already, or it is no longer asked.")
      }
      show(.owner(.automation(automation), change: nil, words: words))
    } catch {
      if await wasNotRead(error, wasLive: wasLive) { await showAutomations(automation) }
    }
  }

  /// Nil: one of them is no longer asked for in exactly this version.
  private func lines(of automation: OwnerAutomation) async throws -> [String]? {
    let all = try JSONDecoder().decode(
      AutomationsAnswer.self, from: await workspace.read("/automations"))
    let sheets =
      all.automations.flatMap { [$0.waiting, $0.again].compactMap(\.self) } + (all.resting ?? [])
    let asked = automation.items.compactMap { item in sheets.first { $0.ref == item } }
    guard !asked.isEmpty, asked.count == automation.items.count,
      asked.allSatisfy({ !$0.text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty })
    else { return nil }
    return asked.flatMap { $0.text.split(separator: "\n").map(String.init) }
  }

  /// Whether to ask again at once. Without a way to the Mac it is asked when there is one.
  private func wasNotRead(_ error: any Error, wasLive: Bool, message: String? = nil) async -> Bool {
    guard workspace.link.isLive else {
      waitsForLink = true
      return false
    }
    // The way came while it was asked, and nobody will say so again.
    if wasLive { refuse(message ?? Words.problem(error)) }
    return !wasLive
  }

  /// The account, plan or site the owner saw on the previous page.
  var account: String? {
    switch item.request {
    case .purge(_, let name), .planLeave(_, let name): name
    default: codes?.site
    }
  }
  /// The names of what is signed by its ids, as the card has them that offered exactly this.
  var codes: NoticeCodes? {
    guard case .owner(.codeSource(let source)) = item.request,
      case .notice(let notice)? = item.card?.body, let codes = notice.codes,
      codes.account == source.account, codes.source == source.source,
      codes.sender == source.sender
    else { return nil }
    return codes
  }

  /// The word beside the pill that leaves the sheet, whose question goes on waiting. With nothing that waits it is only
  /// closed.
  var leave: LocalizedStringKey {
    if isMandate { return "Back" }
    return card == nil && change == nil ? "Cancel" : "Not now"
  }

  /// What is signed cannot be undone, so its button is red.
  var isForGood: Bool {
    guard case .owner(let body, _, _, _) = content else { return false }
    return OwnerWords.isForGood(body)
  }

  // MARK: Reading

  /// The end that was drawn for one reading says nothing about the next one, and nothing is read while it still loads.
  func end(of reading: Int, isVisible: Bool) {
    if case .loading = content { return }
    if isVisible, reading == self.reading { wasReadToTheEnd = true }
  }

  /// Another choice shows other things to read, such as the whole permission, and starts with its usual limits. Where
  /// the task comes first, those limits are why it asks, so they are open for the task, and the page says so.
  private func startAgain() {
    covering =
      switch choice {
      // What the daemon offers as on is on. The owner turns more on, or this off.
      case .always: approval?.term?.covered ?? []
      case .task where startsWithTask: Set(approval?.covers ?? [])
      default: []
      }
    changesLimits = false
    startReadingAgain()
  }

  private func startReadingAgain() {
    // What has just come under the pointer was not meant either.
    if case .since = front { front = .since(uptime()) }
    wasReadToTheEnd = false
    reading += 1
  }

  // MARK: Choices

  var approval: VerifiedApproval? {
    if case .decision(let approval, _) = content { approval } else { nil }
  }

  var draft: DraftCard? {
    guard case .draft(let draft)? = item.card?.body else { return nil }
    return draft
  }

  /// How long the answer counts, in the order of the daemon. A floor card offers one only.
  var standingChoices: [ApprovalDecision] {
    (approval?.choices ?? []).filter {
      strange.isEmpty ? [.once, .task, .always].contains($0) : $0 == .once
    }
  }

  /// The owner has said "Always" already and is asked only for what it leaves out, so the daemon puts the task first.
  var startsWithTask: Bool { standingChoices.first == .task }

  /// The black pill leads to the page of the task, and the act alone is one of the words beside it.
  var isTaskFirst: Bool { choice == .once && startsWithTask && !isTryOut }

  /// Sheets of what a bot does alone, of a form and of a call. They go on waiting when their page is left.
  var isMandate: Bool {
    switch content {
    case .mandate, .errand, .call, .textOrder: true
    default: false
    }
  }

  /// The permission exactly as it would be signed.
  var grant: GrantBody? { approval?.grant(for: choice, covering: covering) }

  func isOffered(_ kind: GrantSwitch) -> Bool {
    approval?.switches(for: choice).contains(kind) == true
  }

  /// Two switches take the place of the words, so there is more to read.
  func changeLimits() {
    changesLimits = true
    startReadingAgain()
  }

  func set(_ kind: GrantSwitch, _ on: Bool) {
    guard isOffered(kind) else { return }
    if on { covering.insert(kind) } else { covering.remove(kind) }
  }

  func takes(_ id: String) -> Bool { !leftOut.contains(id) }

  func take(_ id: String, _ on: Bool) {
    if on { leftOut.remove(id) } else { leftOut.insert(id) }
  }

  /// Each automation that a change of a bot touches holds again only when it is signed with it.
  static func id(_ automation: AutomationRef) -> String { "\(automation.bot)/\(automation.slug)" }

  /// The body as it gets signed: without the automations that lost their tick.
  private func ticked(_ body: OwnerBody) -> OwnerBody {
    func kept(_ all: [AutomationRef]?) -> [AutomationRef]? {
      let left = (all ?? []).filter { takes(Self.id($0)) }
      return left.isEmpty ? nil : left
    }
    switch body {
    case .policy(var policy):
      policy.automations = kept(policy.automations)
      return .policy(policy)
    case .proposal(var proposal):
      proposal.automations = kept(proposal.automations)
      return .proposal(proposal)
    default: return body
    }
  }

  func covers(_ term: MandateTerm, _ kind: GrantSwitch) -> Bool {
    termsCover[term.grant.grantId]?.contains(kind) == true
  }

  func set(_ term: MandateTerm, _ kind: GrantSwitch, _ on: Bool) {
    guard term.switches?.contains(kind) == true else { return }
    if on {
      termsCover[term.grant.grantId, default: []].insert(kind)
    } else {
      termsCover[term.grant.grantId]?.remove(kind)
    }
  }

  /// Another number a day for a new term. The Mac draws the sheet again, and that one is read and signed.
  func setMost(_ number: Int, on term: MandateTerm) async {
    guard !isSigning, !isDrawing, !isDone, let sheet = sheet(of: term),
      sheet.takesNumber(on: term)
    else { return }
    isDrawing = true
    problem = nil
    defer { isDrawing = false }
    let covers = approval == nil ? termsCover : [term.grant.grantId: covering]
    do {
      let draft = sheet.draft(most: number, on: term, covering: covers)
      let drawn = try await workspace.draw(draft)
      // A card changes with it, and `follow` shows that. A sheet from the list has none.
      guard card == nil, case .mandate(let sheets, let leftOut) = content else { return }
      show(.mandate(sheets.map { $0.id == drawn.id ? drawn : $0 }, leftOut: leftOut))
    } catch { problem = Words.problem(error) }
  }

  private func sheet(of term: MandateTerm) -> VerifiedOffer? {
    let all: [VerifiedOffer] =
      switch content {
      case .mandate(let sheets, _): sheets
      case .decision(let approval, _): approval.selection.map { [$0] } ?? []
      default: []
      }
    return all.first { $0.fresh.contains(term) }
  }

  /// The word for an update goes also to a Mac that takes nothing else.
  private var isReached: Bool {
    if case .owner(.rollback, _, _, _) = content {
      workspace.link.takesUpdate
    } else {
      workspace.link.isLive
    }
  }

  var canSign: Bool {
    guard !isStopped, wasReadToTheEnd, !isSigning, !isDrawing, !isDone, isReached,
      workspace.canApprove
    else { return false }
    switch content {
    case .decision(let approval, let differences):
      return !waitsForDraft && differences.isEmpty && approval.payloadText != nil
        && standingChoices.contains(choice)
        && approval.expiresAt > workspace.now()
    case .renewal(let grants, _): return grants.contains { takes($0.body.grantId) }
    case .mandate(let sheets, _): return !sheets.isEmpty
    case .errand(let errand): return errand.record.limit.until > workspace.now().millis
    case .call(let call): return call.sheet.until > workspace.now().millis
    case .textOrder(let card, _):
      return workspace.textSigning?.canSign(card) == true
        && card.order.expiresAt > workspace.now().millis
    case .limits(let limits): return !limits.isEmpty
    case .owner(let body, let change, _, _):
      // What is known by its digest alone cannot be shown, so it cannot be signed.
      switch body {
      case .proposal:
        guard let change else { return false }
        guard NewBotText.begins(change) else { return true }
        guard let bot = newBot else { return NewBotText.isJobOnlyImport(change) }
        return bot.picture == nil || botPicture != nil
      case .policy: return change != nil
      default: return true
      }
    case .loading, .keys, .refused: return false
    }
  }

  /// The sheet shows all of it, and another device signs.
  var handsOver: Bool { handOver != nil && approval != nil && !workspace.canApprove }

  var isTryOut: Bool { workspace.isTryOut }

  /// Why the button is grey, in the order in which the owner can do something about it.
  var hint: LocalizedStringResource? {
    if case .refused = content { return nil }
    if isDone { return nil }
    if handsOver { return isReached ? nil : "This needs a connection to your Mac." }
    if let why = workspace.approving.hint { return why }
    if !isReached { return "This needs a connection to your Mac." }
    if let approval, approval.expiresAt <= workspace.now() { return "This request expired." }
    if approval != nil, approval?.payloadText == nil {
      return "This cannot be shown in full, so it cannot be allowed here."
    }
    if case .decision(_, let differences) = content, !differences.isEmpty {
      return "Check the recipients in the draft, then tap Send again."
    }
    if !wasReadToTheEnd { return "Read to the end to go on." }
    if waitsForDraft { return "Waiting for your Mac to finish preparing this message." }
    return nil
  }

  // MARK: Signing

  func sign() async {
    guard canSign, isMeant else { return }
    await signing { [workspace, card, covering, termsCover, choice, leftOut] in
      switch self.content {
      case .textOrder(let card, _):
        try await workspace.finishTextOrder(card, ifStill: self.isStillAsked)
      case .decision(let approval, _) where approval.vault != nil:
        let always = self.allowsUsesAfter ? self.usesAfter : nil
        // The line has gone since the owner turned it on.
        if self.allowsUsesAfter, always == nil { throw VaultProblem.changed }
        let holds = try await workspace.allowUse(
          approval, always: always, despite: !approval.earlier.isEmpty,
          reason: UseWords.prompt(approval.content, always: always != nil), thread: card?.threadId,
          card: card?.id, ifStill: self.isStillAsked)
        if !holds { self.note = UseWords.stillAsks }
      case .decision(let approval, _):
        try await workspace.decide(
          approval, choice, covering: covering, despite: !approval.earlier.isEmpty,
          reason: ActionWords.prompt(approval), thread: card?.threadId, card: card?.id,
          ifStill: self.isStillAsked)
      case .renewal(let grants, _):
        guard let card else { return }
        try await workspace.renew(
          card, only: grants.filter { !leftOut.contains($0.body.grantId) },
          reason: "Renew these permissions", ifStill: self.isStillAsked)
      case .limits(let limits):
        let counts = try await workspace.submit(
          limits.map(OwnerBody.limit), reason: "Allow these amounts", from: card?.id,
          ifStill: self.isStillAsked)
        if !counts { self.note = Words.countsLater }
      case .owner(.device(let new), _, _, _):
        guard case .device(let code) = self.item.request else { return }
        try await workspace.letIn(
          code, reason: OwnerWords.title(.device(new)), ifStill: self.isStillAsked)
      case .owner(let body, let change, _, _):
        let counts = try await workspace.submit(
          self.ticked(body),
          reason: self.newBot == nil
            ? OwnerWords.title(body, change, of: self.account) : NewBotWords.act,
          from: card?.id, ifStill: self.isStillAsked)
        if !counts { self.note = Words.countsLater }
        if counts, case .resume = body { self.note = self.workspace.stillHeld }
        if counts { await self.askForKeys(of: body, change) }
      case .mandate(let sheets, _):
        try await workspace.confirm(
          sheets, covering: termsCover, reason: "Allow this without asking",
          ifStill: self.isStillAsked)
      case .errand(let errand):
        try await workspace.confirm(
          [errand.offer], covering: termsCover, reason: ErrandWords.prompt(errand),
          ifStill: self.isStillAsked)
      case .call(let call):
        try await workspace.submit(
          .call(OwnerCall(expiresAt: 0, epoch: 0, deviceId: "", nonce: "", sheet: call.sheet)),
          reason: CallWords.prompt(call), ifStill: self.isStillAsked)
      case .loading, .keys, .refused: return
      }
    }
  }

  /// What "Always" at the place of this use would sign.
  var usesAfter: VaultWish? { approval.flatMap(workspace.secrets.alwaysWish) }

  /// It is signed and counts, whatever becomes of this: a hook without a key only takes no call yet.
  private func askForKeys(of body: OwnerBody, _ change: String?) async {
    guard HookKeyWords.speaks(of: body, change: change) else { return }
    let signed: [AutomationRef]? =
      if case .automation(let request) = body { request.items } else { nil }
    let (keys, isWhole) = await workspace.missingHookKeys(for: signed)
    if !keys.isEmpty { shown = .keys(keys) }
    if !isWhole { note = HookKeyWords.later }
  }

  /// "Never" is a rule for the time to come, so it is signed, and read before that. A plain "Deny" is neither.
  func canSignNever(isLive: Bool) -> Bool {
    isLive && !isSigning && !isDone && !isStopped && wasReadToTheEnd && !waitsForDraft
      && approval?.choices.contains(.never) == true
  }

  func never() async {
    guard canSignNever(isLive: workspace.link.isLive), isMeant, let approval else { return }
    await signing { [workspace, item] in
      try await workspace.decide(
        approval, .never, reason: "Never allow this", thread: item.card?.threadId,
        card: item.card?.id, ifStill: self.isStillAsked)
    }
  }

  /// "Not now", whatever is asked.
  func putAway() async { if approval == nil { dismiss() } else { await deny() } }

  func deny() async {
    guard let approval else { return close() }
    do {
      try await workspace.deny(
        approval.actionId, expiresAt: approval.expiresAt.millis, thread: item.card?.threadId,
        card: item.card?.id)
      close()
    } catch { problem = Words.problem(error) }
  }

  /// The change of the rules that this sheet can put away.
  var change: ProposalId? {
    if case .owner(.policy(let policy), _, _, _) = content { policy.pendingId } else { nil }
  }

  func decline() async {
    guard let change, !isSigning, !isDone else { return }
    do {
      try await workspace.decline(change: change)
      isDone = true
      close()
    } catch { problem = Words.problem(error) }
  }

  func dismiss() { if !isSigning { close() } }

  private func signing(_ work: () async throws -> Void) async {
    guard !isSigning else { return }
    isSigning = true
    problem = nil
    defer {
      isSigning = false
      // What came in while the face was asked counts now.
      follow()
    }
    do {
      try await work()
      isDone = true
      if case .keys = content { return }
      if note == nil { close() }
    } catch WorkspaceError.notSigned {
      // A closed Face ID changes nothing.
    } catch WorkspaceError.askedNoLonger {
      if case .textOrder = item.request {
        refuse("The order changed or ended. Open it again to check the latest details.")
      }
      // `follow` shows what became of the card.
    } catch DaemonError.refused(let body) where body.asksToReadRestore {
      close()
      readRestore()
    } catch DaemonError.refused(let body)
      where isRules && [.conflict, .stalePolicy].contains(body.code)
    {
      await showAnew(body)
    } catch {
      if case .device = item.request {
        problem = AddMac.problem(error)
      } else {
        problem = Words.problem(error)
      }
    }
  }

  /// An acceptance also advances the version, and another edit can follow a rejection. Only a change
  /// that lapsed over older rules can be put down anew. Its new text needs another signature.
  private func showAnew(_ conflict: ErrorBody) async {
    guard case .owner(.policy(var policy), _, _, _) = content else { return }
    let ended = "This was answered already, or it is no longer asked."
    let state = conflict.details?["state"]
    guard state == nil || state == .string("lapsed") else { return refuse(ended) }
    do {
      let now = try await workspace.policy()
      if let there = now.pending.first(where: { $0.pendingId == policy.pendingId }) {
        guard there.policyVersion == now.policyVersion else {
          return refuse("Your rules changed in the meantime, so this no longer fits them.")
        }
        policy.diffDigest = there.diffDigest
      } else {
        guard state == .string("lapsed") || conflict.code == .stalePolicy,
          now.policyVersion > policy.policyVersion
        else { return refuse(ended) }
        guard let items else {
          return refuse("Your rules changed in the meantime, so this no longer fits them.")
        }
        let answer = try await workspace.stage(items)
        isPutDownAnew = true
        guard answer.inForce != true else {
          isDone = true
          return close()
        }
        (policy.pendingId, policy.diffDigest) = (answer.pendingId, answer.diffDigest)
        policy.policyVersion = answer.policyVersion
      }
      await showChange(policy)
      if case .owner = content { problem = Self.changedMeanwhile }
    } catch { problem = Words.problem(error) }
  }
  private var isRules: Bool { if case .owner(.policy, _, _, _) = content { true } else { false } }
  static let changedMeanwhile =
    "Your rules changed in the meantime. This is the change as it is now, so read it once more."
}

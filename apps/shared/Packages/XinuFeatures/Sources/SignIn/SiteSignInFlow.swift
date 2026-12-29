import Foundation
import Observation
import XinuCards
import XinuProtocol
import XinuStore
import XinuSync

/// One sign-in at a site, from the tap on the card to its end (R-619). What is typed stands here only until it is sent,
/// and this alone decides when that is. A value goes to the Mac once. What is asked again is how it went.
@MainActor @Observable
final class SiteSignInFlow {
  enum Page: Equatable {
    /// The page goes dark and says what it asks for.
    case opening
    case fields
    /// Its name has letters that can pass for others.
    case strange(StrangeAddress)
    /// The Mac has the login, and the owner closed Face ID.
    case signature
    /// It is on its way, or the site is being asked.
    case sending
    case code
    case said(Said)
    /// The site shows no name, so the owner says whose account it is.
    case same
  }

  struct Said: Equatable {
    var words: String
    var more: String?
    var offer: Offer
  }

  enum Offer: Equatable {
    case signedIn, again, page, done, close
    /// The same signed request asks once more how it went.
    case look
  }

  /// What was signed and sent. The same bytes under the same id start nothing a second time.
  private struct Sent {
    let signed: OwnerSigned
    let stage: StageAnswer
    let op: UUID
    let at: Date
    let keep: Bool
  }

  let ask: SiteAsk
  @ObservationIgnored let workspace: Workspace
  @ObservationIgnored private let stage: Stage
  /// The time that the countdown goes by.
  @ObservationIgnored var now: @Sendable () -> Date
  private(set) var page = Page.opening
  /// The page that the login goes to. The sheet shows this one, and this one is signed.
  private(set) var place: StageAnswer?
  private(set) var until: Date?
  /// Said above the fields: why they are asked for once more.
  private(set) var note: String?
  private(set) var isBusy = false
  private(set) var isDone = false

  // What is typed. Nothing but the fields of the sheet and `take` reads it.
  var username = ""
  var password = ""
  var code = ""
  var keep = true

  @ObservationIgnored private var token: String?
  private var sent: Sent?
  /// Counts up with each beginning and each end. Whatever comes back for an earlier one is dropped.
  @ObservationIgnored private var turn = 0
  @ObservationIgnored private var ending: Task<Void, Never>?
  @ObservationIgnored private var passed: Set<StrangeAddress> = []
  /// The app was not in front, and the page was given back.
  @ObservationIgnored private var begins = false
  @ObservationIgnored private var after: ActionEffect?

  static let known: Set<String> = ["username", "password", "code"]
  /// So long a page may take to open, and so long the Mac may be silent before the owner hears of it.
  @ObservationIgnored var patience: TimeInterval = 45
  /// The site has five minutes from the signature, whatever it asks for.
  private static let afterSignature: TimeInterval = 300

  init(_ ask: SiteAsk, workspace: Workspace, stage: Stage) {
    (self.ask, self.workspace, self.stage, now) = (ask, workspace, stage, workspace.now)
    if ask.isDone { page = .same }
  }

  var address: SiteAddress? { SiteAddress(place?.address ?? ask.site.address) }
  /// In the order in which a page has them.
  var fields: [String] {
    ["username", "password", "code"].filter { place?.fields.contains($0) == true }
  }
  var canKeep: Bool { place?.canKeep == true }
  var isLive: Bool { workspace.link.isLive }
  var canSubmit: Bool {
    page == .fields && isLive && !fields.isEmpty && fields.allSatisfy { !typed($0).isEmpty }
  }
  var canSubmitCode: Bool { page == .code && isLive && !code.trimmed.isEmpty }
  /// The site has it, or is about to, so nothing is taken back any more.
  var isSent: Bool { sent != nil }

  // MARK: The page

  /// The sheet is there. It has no say in when this ends: a page that opens after the sheet has gone is given back.
  func start() {
    if page == .opening, turn == 0 { Task { await begin() } }
  }

  /// Asks for the page. A request whose answer was lost is made anew, because the Mac tells what it holds only once.
  func begin(_ note: String? = nil) async {
    let turn = starts()
    self.note = note
    page = .opening
    guard workspace.canApprove else {
      return say(Words.problem(WorkspaceError.cannotApprove), .page)
    }
    let end = workspace.now().addingTimeInterval(patience)
    var wasLost = false
    while true {
      do {
        let place = try await workspace.beginSignIn(
          at: ask.account, card: ask.card, from: .sheet)
        guard turn == self.turn else { return await workspace.dropSignIn(place.stageId) }
        return take(place)
      } catch {
        guard turn == self.turn else { return }
        let reason = (error as? DaemonError)?.body?.signInReason
        let isOurs = reason == "told_once" || (wasLost && reason == "under_way")
        guard Self.isLost(error) || isOurs, workspace.now() < end else { return refused(error) }
        wasLost = true
        try? await Task.sleep(for: Self.betweenTries)
        guard turn == self.turn else { return }
      }
    }
  }

  private func take(_ place: StageAnswer) {
    self.place = place
    guard let card = SiteAddress(ask.site.address), let here = SiteAddress(place.address),
      here.isSamePlace(as: card)
    else { return give(back: SiteWords.elsewhere, .page) }
    guard !place.fields.isEmpty, Set(place.fields).isSubset(of: Self.known) else {
      return give(back: SiteWords.otherFields, .page)
    }
    ends(at: Date(millis: place.until), SiteWords.timeOver)
    if let strange = StrangeAddress(here.host), !passed.contains(strange) {
      page = .strange(strange)
    } else {
      page = .fields
    }
  }

  func insist(on strange: StrangeAddress) {
    guard page == .strange(strange) else { return }
    passed.insert(strange)
    page = .fields
  }

  // MARK: Sending

  func submit() async {
    guard canSubmit, let place else { return }
    let turn = self.turn
    page = .sending
    note = nil
    do {
      let token = try await handOver(to: place)
      guard turn == self.turn else { return }
      guard let token else { return give(back: SiteWords.otherFields, .page) }
      self.token = token
    } catch {
      guard turn == self.turn else { return }
      return refused(error)
    }
    await sign()
  }

  /// The one place where a login leaves this device. The fields are empty before the first byte goes.
  private func handOver(to place: StageAnswer) async throws -> String? {
    let values = fields.map { ($0, typed($0)) }
    empty()
    var token: String?
    let turn = self.turn
    for (field, value) in values {
      // The owner closed the sheet between two fields.
      guard turn == self.turn else { return nil }
      token = try await workspace.hand(value, as: field, to: place).token ?? token
    }
    return token
  }

  /// Face ID, for the address that the sheet shows.
  func sign() async {
    guard let place, let token, page == .sending || page == .signature else { return }
    let turn = self.turn
    page = .sending
    let keep = canKeep && keep
    let fill = OwnerSiteFill(
      expiresAt: 0, epoch: 0, deviceId: "", nonce: "", account: ask.account,
      address: place.address, attempt: place.attempt, token: token, keep: keep)
    do {
      let signed = try await workspace.signFill(
        fill, reason: OwnerWords.title(.siteFill(fill)), ifStill: { turn == self.turn })
      guard turn == self.turn else { return }
      self.token = nil
      let sent = Sent(signed: signed, stage: place, op: UUID(), at: now(), keep: keep)
      self.sent = sent
      quiet()
      await follow(sent)
    } catch WorkspaceError.notSigned {
      if turn == self.turn { page = .signature }
    } catch {
      guard turn == self.turn else { return }
      give(back: Words.problem(error), .again)
    }
  }

  /// Asks how it went until somebody knows.
  func look() async {
    guard let sent, case .said(let said) = page, said.offer == .look else { return }
    await follow(sent)
  }

  private func follow(_ sent: Sent) async {
    let turn = self.turn
    page = .sending
    let end = sent.at.addingTimeInterval(Self.afterSignature)
    var silent: Date?
    while turn == self.turn {
      do {
        let answer = try await workspace.fill(
          sent.signed, shown: sent.stage, at: ask.account, as: sent.op)
        if turn == self.turn { settle(answer) }
        return
      } catch DaemonError.refused(let body) where body.code == .timeout {
        // It goes on there. The same request waits for its end.
        silent = nil
        guard now() < end else { break }
      } catch {
        guard turn == self.turn else { return }
        guard Self.isLost(error) else { return refused(error) }
        let since = silent ?? now()
        silent = since
        guard now().timeIntervalSince(since) < patience else { break }
      }
      try? await Task.sleep(for: Self.betweenTries)
    }
    if turn == self.turn { say(SiteWords.unknown, .look) }
  }

  // MARK: The code

  /// The page for a code has no stage of its own before this, so the owner can take their time to fetch it.
  func submitCode() async {
    guard canSubmitCode, let sent else { return }
    let turn = self.turn
    page = .sending
    note = nil
    quiet()
    let value = takeCode()
    do {
      let place = try await workspace.beginSignIn(at: ask.account, card: ask.card, from: .code)
      guard turn == self.turn else { return await workspace.dropSignIn(place.stageId) }
      let shown = sent.stage
      self.place = place
      guard place.address == shown.address, place.attempt == shown.attempt,
        place.fields == ["code"]
      else { return give(back: SiteWords.elsewhere, .page) }
      let answer = try await answer(to: value, at: place)
      guard turn == self.turn else { return }
      settle(answer)
      if page == .code { note = SiteWords.codeAgain }
    } catch is Silent {
      if turn == self.turn { say(SiteWords.unknown, .page) }
    } catch {
      guard turn == self.turn else { return }
      // Nothing was typed into the page, which still waits.
      let isCut = Self.isLost(error) || error is CodeNeverCame
      let reason = (error as? DaemonError)?.body?.signInReason
      guard isCut || reason == "told_once" else { return refused(error) }
      waitForCode()
      note = SiteWords.codeCut
    }
  }

  private func waitForCode() {
    guard let sent else { return }
    ends(at: sent.at.addingTimeInterval(Self.afterSignature), SiteWords.codeTimeOver)
    page = .code
  }

  private struct Silent: Error {}

  /// The code goes once. When its answer is lost, the same request without the code asks how it went.
  private func answer(to code: String, at place: StageAnswer) async throws -> FillAnswer {
    let op = UUID()
    do {
      guard let result = try await workspace.hand(code, as: "code", to: place, op: op).result
      else { throw DaemonError.unreadable }
      return result
    } catch  where Self.isLost(error) {
      let end = now().addingTimeInterval(patience)
      while now() < end {
        try await Task.sleep(for: Self.betweenTries)
        do {
          if let result = try await workspace.outcome(ofCode: op, in: place) { return result }
        } catch  where Self.isLost(error) {
          // The line is still down. The next round asks again.
        }
      }
      throw Silent()
    }
  }

  // MARK: What came of it

  private func settle(_ answer: FillAnswer) {
    guard !answer.ok else {
      let isLost = sent?.keep == true && answer.kept != true
      quiet()
      return say(answer.words, more: isLost ? SiteWords.notKept : nil, .signedIn)
    }
    goOn(answer.next, answer.words, why: answer.why)
  }

  private func goOn(_ next: SignInNext?, _ words: String, why: SignInWhy? = nil) {
    switch next {
    case .code where sent != nil: waitForCode()
    case .done: say(words, .done)
    // The owner reads why above the empty fields, and types it once more.
    case .again where why == .rejected: Task { await begin(words) }
    case .again: say(words, .again)
    case .anew, .leave: say(words, .close)
    default: say(words, .page)
    }
  }

  private func refused(_ error: any Error) {
    let body = (error as? DaemonError)?.body
    let words = body.map(\.message) ?? ""
    drop()
    if let body, let next = body.signInNext, !words.isEmpty {
      return goOn(
        next == .code ? .page : next, words, why: body.signInReason.map(SignInWhy.init(rawValue:)))
    }
    if let alone = body?.signInReason.flatMap(SiteWords.alone) {
      return say(alone.words, alone.offer)
    }
    say(Self.isLost(error) ? SiteWords.cut : Words.problem(error), .again)
  }

  private func say(_ words: String, more: String? = nil, _ offer: Offer) {
    page = .said(Said(words: words, more: more, offer: offer))
  }
  private func give(back words: String, _ offer: Offer) {
    drop()
    say(words, offer)
  }

  private static func isLost(_ error: any Error) -> Bool {
    switch error {
    case is NoWord, is TransportError, DaemonError.down, DaemonError.unsigned: true
    default: false
    }
  }
  private static let betweenTries: Duration = .milliseconds(500)

  // MARK: Taps

  func again() async { await begin() }

  /// The page itself, in the live view, once this sheet is gone.
  func toPage() {
    after = ask.page
    isDone = true
  }

  /// "Done": the Mac looks at the page. Where it could not know who is there, the owner says so first.
  func done() async {
    // The card may have learned it since the sheet was opened.
    let card = try? await workspace.store.card(ask.card)
    let body = card.flatMap { if case .signIn(let body) = $0.body { body } else { nil } }
    if (body?.site ?? ask.site).asksSame == true {
      page = .same
    } else {
      await answer(same: nil)
    }
  }

  func answer(same: Bool?) async {
    guard !isBusy else { return }
    isBusy = true
    defer { isBusy = false }
    var fields: JSONObject = ["action": .string("done")]
    if let same { fields["same"] = .bool(same) }
    do {
      _ = try await workspace.now(
        Mutation(
          kind: .other, route: "POST /cards/\(ask.card)/answer",
          body: ["answer": .object(fields)]))
      close()
    } catch is CancellationError {} catch { note = Words.problem(error) }
  }

  func close() { isDone = true }

  /// The sheet is gone, by whatever way.
  func closed() {
    turn += 1
    empty()
    quiet()
    let (place, after, stage, workspace) = (place, after, stage, workspace)
    (self.after, self.place, token) = (nil, nil, nil)
    Task {
      // The page is the owner's again before the view opens.
      if let place { await workspace.dropSignIn(place.stageId) }
      if let after { await stage.perform(after, card: nil) }
    }
  }

  // MARK: Not in front, and too late

  /// Another app is in front. The owner may fetch a code there, so the page keeps waiting for that. A login that is only
  /// half typed is begun anew.
  func left() {
    empty()
    switch page {
    case .opening, .fields, .strange, .signature: break
    case .sending where sent == nil: break
    default: return
    }
    turn += 1
    drop()
    page = .opening
    begins = true
  }

  func cameBack() async {
    guard begins else { return }
    begins = false
    await begin()
  }

  /// From here on nothing may come back for what was before.
  private func starts() -> Int {
    turn += 1
    empty()
    drop()
    (sent, begins) = (nil, false)
    return turn
  }

  private func drop() {
    quiet()
    token = nil
    guard let place else { return }
    self.place = nil
    let workspace = workspace
    Task { await workspace.dropSignIn(place.stageId) }
  }

  private func ends(at end: Date, _ words: String) {
    until = end
    ending?.cancel()
    let left = max(0, end.timeIntervalSince(now()))
    ending = Task { [weak self] in
      guard (try? await Task.sleep(for: .seconds(left))) != nil else { return }
      self?.timeIsUp(words)
    }
  }
  private func timeIsUp(_ words: String) {
    turn += 1
    empty()
    give(back: words, .again)
  }
  /// No time runs any more that the owner has to keep.
  private func quiet() {
    ending?.cancel()
    until = nil
  }

  // MARK: What is typed

  private func typed(_ field: String) -> String {
    switch field {
    case "username": username.trimmed
    case "password": password
    default: code.trimmed
    }
  }
  private func takeCode() -> String {
    defer { empty() }
    return code.trimmed
  }
  private func empty() { (username, password, code) = ("", "", "") }
}

extension String {
  fileprivate var trimmed: String { trimmingCharacters(in: .whitespacesAndNewlines) }
}

import Foundation
import Observation
import XinuCards
import XinuCompat
import XinuProtocol
import XinuStore
import XinuSync
import XinuVerify

/// What the one sheet of the page shows now, and what a tap on it does. The daemon holds how far a connection is; this
/// holds a sign-in for as long as the sheet is open and writes none of it down (rules 6 and 27).
@MainActor @Observable
final class ConnectionFlow {
  enum Page: Equatable {
    /// A service that could be connected.
    case service(String)
    /// The same for an account at work, when an organisation usually wants to be asked first.
    case work(String)
    case detail
    case guide
    case key
    /// The tools of a connector, and what bots may do with each.
    case tools
    /// Which bots may use the account of a site.
    case bots
    /// The conversations of an account, and what bots may do in each.
    case conversations
    case notes
    /// The service has the word: its page is open, or its answer is being checked.
    case waiting
    /// The page on which the owner would sign in has letters in its name that can pass for others.
    case strange(StrangeAddress)
    case choice(SignInAnswer)
    /// The window was closed and no answer came. Whether the owner changed their mind or the page showed an error that
    /// leads nowhere, only they know. The sign-in with this state is still open.
    case unanswered(state: String)
    case connected(account: String, item: String)
    case trouble(Trouble)
    case confirmRemoval(part: AccountId?)
    case removed(Removed)
    case said(String)
  }

  /// What was just removed. The row may be gone before the owner has read this page.
  struct Removed: Equatable {
    let service: String
    /// Set when only this part went.
    let part: String?
    /// What the owner calls it, as a mail address.
    var label: String?
    let accounts: [AccountId]

    /// Named on the sheet that deletes what was read there.
    var account: String {
      let whole = label ?? service
      return part.map { "\(whole) (\($0))" } ?? whole
    }
  }

  /// Why it went no further, and what helps.
  struct Trouble: Equatable {
    var sentence: String
    var act: Act?
  }

  enum Act: Equatable {
    case signIn, tryAgain
    case allow(AccountId)
    case checkAgain, tryNow, startSetup, seeWhy, enterKey
    /// Of a server that never worked: the same one at another address.
    case changeAddress
    case remove
    case administrator([Blocked])
    case show(AccountId)
    case openBackup
  }

  /// A part that an administrator has not allowed.
  struct Blocked: Equatable {
    let id: AccountId
    let name: String
  }

  let model: ConnectionsModel
  @ObservationIgnored private let stage: Stage
  /// Where the way back may be open.
  @ObservationIgnored private let ports: [UInt16]
  /// Counts the time between two looks for an answer that got lost.
  @ObservationIgnored private let clock: any Clock<Duration>
  private(set) var page: Page
  /// The space that a card asks for. Its button stands first, and the owner still has both.
  let space: Slug?
  /// The connection that this is about, once it exists.
  private(set) var id: AccountId?
  private(set) var isBusy = false
  /// What the last check of a guide missed, in the words of the daemon.
  private(set) var missing: String?
  /// What it found so far, while nothing is wrong and something is still to come.
  private(set) var found: String?
  /// Of which something is kept, the newest first.
  private(set) var chats: [ConnectionChoice] = []
  /// A page that the service made for this one set-up.
  private(set) var ownPage: URL?
  /// The parts of a suite that the owner took out of the sentence.
  var leftOut: Set<String> = []
  /// What the page `tools` shows and the owner sets.
  var tools: ToolChoices?
  /// What the page `conversations` shows and the owner sets. Nil while the service is asked for them.
  var conversations: ConversationChoices?
  /// Back and a second tap can open the same account before the first answer arrives.
  @ObservationIgnored private var conversationVisit = 0
  /// Slack is asked for what the owner types. The answer to earlier words is for nobody.
  private(set) var isSearching = false
  /// The words that Slack has answered, and why it did not answer the last ones.
  private(set) var searched: String?
  private(set) var searchProblem: String?
  /// There are more than the Mac goes through, so the one that is looked for may be missing.
  private(set) var isSearchCut = false
  @ObservationIgnored private var searches = 0
  var notes: NotesChoices?
  /// The connector whose address was wrong. The one that is added now takes its place.
  private(set) var changing: ConnectionView?
  private(set) var isDone = false
  /// The connection that was opened on its own is found, and its repair has begun where one was asked for.
  @ObservationIgnored private var hasBegun = false
  /// Runs once the sheet is gone, because the app shows one sheet at a time.
  @ObservationIgnored private var after: ActionEffect?
  /// The guide goes on where it was once the signature is given or put away.
  @ObservationIgnored private var comesBack = false
  /// The last sign-in that began, for whoever wants it once more.
  @ObservationIgnored private var last: (id: AccountId, use: OAuthStartRequest.Use?)?
  /// Sites that the owner looked at and called right, for this sheet.
  @ObservationIgnored private var passed: Set<StrangeAddress> = []
  /// What was just asked to be allowed, for the sentence of a refusal.
  @ObservationIgnored private var wanted: AccountId?

  init(
    _ page: Page, id: AccountId? = nil, for space: Slug? = nil, model: ConnectionsModel,
    stage: Stage,
    ports: [UInt16] = Loopback.ports, clock: any Clock<Duration> = ContinuousClock()
  ) {
    (self.page, self.id, self.model, self.stage, self.ports) = (page, id, model, stage, ports)
    (self.space, self.clock) = (space, clock)
  }

  private var host: any ConnectionsHost { model.host }
  var row: ConnectionView? { model.row(id) }
  var service: ServiceView? {
    switch page {
    case .service(let service), .work(let service): model.service(service)
    default: model.service(of: row)
    }
  }
  var name: String { row.map(model.name) ?? service?.name ?? "" }
  var waitingWords: String {
    if service?.signIn == .macPermission {
      return "Looking for Notes on your Mac. If macOS asks, choose Allow there."
    }
    return "Sign in at \(name). Xinu Bot looks whether it works as soon as you are back."
  }
  /// Where a new connection can go, the one that was asked for first.
  var spaces: [Slug] { space == "work" ? ["work", "personal"] : ["personal", "work"] }
  var canOpenBackup: Bool { stage.catalog.hasSurface(Self.backup) }
  private static let backup = "backup"

  /// Follows the one connection that a card or a notice has opened. A phone that a notice has woken may have no way to
  /// the Mac yet, so the repair begins with the first list that has the connection, and only once.
  func follow(ruledBy thing: String? = nil, repairs: Bool) async {
    await model.follow {
      guard !self.hasBegun, !Task.isCancelled else { return }
      if let row = self.model.row(ruledBy: thing) { self.show(account: row.id) }
      guard let row = self.row else { return }
      self.hasBegun = true
      // By itself: a line that drops while the owner is at the page of the service ends the reading, not the sign-in.
      if repairs || (thing != nil && row.pendingId != nil) { Task { await self.repair() } }
    }
  }

  // MARK: Taps

  func connect(to space: Slug) async {
    guard let service else { return }
    if case .service = page, space == "work", service.workNote != nil {
      return show(.work(service.id))
    }
    await run {
      var body: JSONObject = ["service": .string(service.id), "space": .string(space)]
      if let parts = service.parts, !self.leftOut.isEmpty {
        body["parts"] = .array(
          parts.map(\.id).filter { !self.leftOut.contains($0) }.map(JSONValue.string))
      }
      let made = try await self.host.now(
        Mutation(kind: .other, route: "POST /accounts", body: body)
      ).read(AccountAnswer.self)
      guard let row = made.accounts.first else { throw DaemonError.unreadable }
      self.id = row.id
      await self.model.load()
      try await self.go(on: row)
    }
  }

  /// The one tap that repairs, from the card or the row.
  func repair() async {
    guard let row else { return }
    if row.paused || row.words == .removing { return show(.detail) }
    if row.pendingId != nil, row.reason == nil { return await lookAtTools() }
    switch row.reason {
    case "issuer_changed": show(.detail)
    case "server_unreachable", "turned_away", "bad_answer", "interrupted", "folder_closed":
      await check()
    case "no_server", "moved", "files_changed": trouble(about: row.reason ?? "")
    case "admin_must_approve": trouble(about: "admin_must_approve")
    case "more_access_needed":
      if let part = row.parts?.first(where: { $0.reason == row.reason }) {
        await allow(part.id)
      } else {
        await signIn()
      }
    // Without a page to sign in at, all that is left is to look once more.
    case _ where row.next == nil && service?.signIn == .macPermission: await check()
    case _ where row.next == nil && service?.signIn != ServiceView.SignIn.none: await signIn()
    default: await run { try await self.go(on: row) }
    }
  }

  func signIn() async { await run { try await self.signIn(self.id, use: nil) } }

  /// The same sign-in from its beginning, where another account can be chosen. The one before ends with it.
  func signInOnceMore() async {
    await run { try await self.signIn(self.last?.id ?? self.id, use: self.last?.use) }
  }

  func insist(on site: StrangeAddress) async {
    passed.insert(site)
    await signInOnceMore()
  }

  /// The owner has read at the service that their organisation does not allow it. That page never leads back.
  func organisationRefused() async {
    guard case .unanswered(let state) = page else { return }
    await run {
      do {
        _ = try await self.finish(["state": .string(state), "error": .string(Self.refusedThere)])
      } catch DaemonError.refused {
        await self.model.load()
      }
      self.trouble(about: "admin_must_approve")
    }
  }
  /// In the words that a service has for it, which the daemon knows.
  private static let refusedThere = "admin_consent_required"

  /// More access for one part, and what works goes on. Where the owner decides on its own whether bots may change
  /// something, only the sign-in that was for that asks for it again: "Allow" gives back what the part had.
  func allow(_ part: AccountId) async {
    wanted = part
    let own = row?.parts?.first { $0.id == part }
    let isWanted = last?.id == part && last?.use == .readWrite
    let asksMore = own?.edits == nil ? own?.words == "working" || part == self.id : isWanted
    await run { try await self.signIn(part, use: asksMore ? .readWrite : nil) }
  }

  /// Bots may change files here from now on, for which the service asks once more, or read them alone.
  func letEdit(_ part: AccountId, _ isOn: Bool) async {
    wanted = part
    await run {
      if isOn { return try await self.signIn(part, use: .readWrite) }
      // "Allow" would otherwise ask for it once more.
      if self.last?.id == part { self.last = nil }
      _ = try await self.host.now(
        .connection(part, "reauth", ["mode": .string("check"), "use": .string("read")]))
      await self.model.load()
      self.page = .detail
    }
  }

  func add(part service: String) async {
    guard let row else { return }
    await run {
      let made = try await self.host.now(
        Mutation(
          kind: .other, route: "POST /accounts",
          body: [
            "service": .string(service), "space": .string(row.space), "suite": .string(row.id),
          ])
      ).read(AccountAnswer.self)
      await self.model.load()
      let part = made.accounts.first?.parts?.first { $0.service == service }?.id
      self.wanted = part
      try await self.signIn(part ?? row.id, use: nil)
    }
  }

  /// Without the part that an administrator holds back (rule 16).
  func connect(without part: AccountId) async {
    await run {
      _ = try await self.host.now(Mutation(kind: .other, route: "DELETE /accounts/\(part)"))
      await self.model.load()
      try await self.signIn(self.id, use: nil)
    }
  }

  /// "Check now", "Next" and "Check": the daemon looks how far it is.
  func check() async {
    await run { try await self.look() }
  }

  func enter(_ values: [String: String]) async {
    await run {
      try await self.post(values)
      try await self.look()
    }
  }

  func choose(_ choice: SignInChoice) async {
    guard case .choice(let asked) = page, let choiceId = asked.choiceId else { return }
    await run {
      let answer = try await self.finish([
        "choiceId": .string(choiceId), "choice": .string(choice.rawValue),
      ])
      self.settle(answer)
    }
    if choice == .cancel { close() }
  }

  func pause(_ part: AccountId? = nil) async {
    guard let id = part ?? id else { return }
    await run {
      _ = try await self.host.now(.connection(id, "pause"))
      await self.model.load()
      self.page = .detail
    }
  }

  /// Codes for a sign-in at this site are read here no more.
  func stopCodes(for site: AccountId) async {
    await run {
      _ = try await self.host.now(
        Mutation(kind: .other, route: "DELETE /accounts/\(site)/code-source"))
      await self.model.load()
    }
  }

  /// To read again takes the owner's signature. The sheet for it comes when this one is gone.
  func resume(_ part: AccountId? = nil) async {
    guard let id = part ?? id else { return }
    await run { try await self.sign("connection.\(id).paused", value: false) }
  }

  /// What waits for a signature of this connector, or else its tools as they are. A server without tools is signed as it
  /// is; of its tools the owner chooses first.
  func lookAtTools() async { await run { try await self.lookAtWhatWaits() } }

  func signTools() async {
    guard let choices = tools, choices.canGoOn else { return }
    await run {
      if !choices.isEdited, let change = choices.change { return self.sign(change, choices) }
      try await self.sign(choices.items)
    }
  }

  /// The conversations as the service has them now. That can take a moment, and the owner may leave meanwhile.
  func lookAtConversations() async {
    guard let id else { return }
    conversations = nil
    show(.conversations)
    let visit = conversationVisit
    do {
      let found = try await host.connections(choicesOf: id, conversation: nil)
      guard isCurrentConversationVisit(visit, account: id) else { return }
      conversations = ConversationChoices(
        found.choices ?? [], incomplete: found.choicesIncomplete == true)
    } catch is CancellationError {} catch {
      guard isCurrentConversationVisit(visit, account: id) else { return }
      await model.load()
      guard isCurrentConversationVisit(visit, account: id) else { return }
      missing = Words.problem(error)
    }
  }

  /// Looks for what stands in the field, once the owner has stopped typing for a moment. Other words end it.
  func search(_ words: String, after pause: Duration = .milliseconds(400)) async {
    endSearch()
    guard let id, page == .conversations, let wanted = conversations?.search(for: words) else {
      return
    }
    let (visit, mine) = (conversationVisit, searches)
    func isWanted() -> Bool {
      mine == searches && isCurrentConversationVisit(visit, account: id)
    }
    isSearching = true
    defer { if mine == searches { isSearching = false } }
    do {
      try await clock.sleep(for: pause)
      let found = try await host.connections(choicesOf: id, conversation: wanted)
      guard isWanted() else { return }
      conversations?.add(ConversationChoices(found.choices ?? []).places)
      searched = wanted
      isSearchCut = found.choicesIncomplete == true && ConversationChoices.linked(words) == nil
    } catch is CancellationError {} catch {
      if isWanted(), !Task.isCancelled { searchProblem = Words.problem(error) }
    }
  }
  private func endSearch() {
    searches += 1
    (isSearching, searched, searchProblem, isSearchCut) = (false, nil, nil, false)
  }

  private func isCurrentConversationVisit(_ visit: Int, account: AccountId) -> Bool {
    page == .conversations && id == account && conversationVisit == visit && !isDone
  }

  func signConversations() async {
    guard let choices = conversations, choices.canGoOn else { return }
    await run { try await self.sign(choices.items) }
  }

  func signNotes() async {
    guard page == .notes, let id, let item = notes?.item(for: id) else { return }
    await run { try await self.sign([item]) }
  }

  private func chooseNotes(_ id: AccountId) async throws {
    notes = nil
    show(.waiting)
    let found = try await host.connections(choicesOf: id, conversation: nil)
    guard let choices = NotesChoices(found.choices ?? []) else {
      show(.guide)
      missing = "The list of notes is no longer available. Check again."
      return
    }
    notes = choices
    show(.notes)
  }

  func folders() async -> [PolicyNow.Folder] { (try? await host.policy())?.folders ?? [] }

  /// A server that no list has. What the Mac refuses of it is said on the same page, so that nothing is typed twice.
  func add(
    _ definition: JSONValue, named name: String?, to space: Slug,
    of service: String = AddByAddress.service
  ) async {
    missing = nil
    await run {
      var body: JSONObject = [
        "service": .string(service), "space": .string(space), "definition": definition,
      ]
      if let name { body["label"] = .string(name) }
      do {
        let made = try await self.host.now(
          Mutation(kind: .other, route: "POST /accounts", body: body)
        ).read(AccountAnswer.self)
        guard let row = made.accounts.first else { throw DaemonError.unreadable }
        self.id = row.id
        if let old = self.changing {
          self.changing = nil
          _ = try await self.host.now(Mutation(kind: .other, route: "DELETE /accounts/\(old.id)"))
        }
      } catch DaemonError.refused(let body)
        where [.invalidArgument, .notFound, .unsupported].contains(body.code)
      {
        return self.miss("Your Mac did not take this: \(body.message).")
      }
      await self.model.load()
      if let row = self.row { try await self.go(on: row) }
    }
  }

  /// The page that adds a server, with what is known of this one.
  func changeAddress() {
    guard let row, row.address != nil else { return }
    changing = row
    show(.service(AddByAddress.service))
  }

  /// The bots that may use the account of a site. Fewer of them count at once, and more take the owner's signature.
  func allow(bots: [Slug]) async {
    guard let key = row?.botsKey else { return }
    await run {
      try await self.sign([
        PolicyNow.Item(kind: "thing_setting", key: key, value: .array(bots.map(JSONValue.string)))
      ])
    }
  }

  /// Without a key it is what waits for a signature of this connection.
  func signStep(_ key: String?) async {
    comesBack = true
    await run {
      if let key { return try await self.sign(key, value: true) }
      let waiting = try await self.host.policy()
      guard self.host.canApprove else { throw WorkspaceError.cannotApprove }
      guard let change = waiting.pending.first(where: { $0.pendingId == self.row?.pendingId })
      else { return try await self.look() }
      self.signNext(
        PolicyPendingAnswer(
          pendingId: change.pendingId, diff: change.diff, diffDigest: change.diffDigest,
          policyVersion: change.policyVersion ?? waiting.policyVersion,
          automations: change.automations))
    }
  }

  /// Something happened at the service, or the owner is back: the guide looks how far it is.
  func lookAgain() async {
    if page == .guide, !isBusy, !isDone { await check() }
  }

  func remove(_ part: AccountId?) async {
    guard let id = part ?? id else { return }
    let (service, label, one) = (name, row?.label, row?.parts?.first { $0.id == part })
    // Where nobody ever signed in, nothing was read.
    let isNew = one.map { $0.words == "not_finished" } ?? (row?.words == .notFinished)
    let accounts = one.map { [$0.id] } ?? [id] + (row?.parts ?? []).map(\.id)
    await run {
      _ = try await self.host.now(Mutation(kind: .other, route: "DELETE /accounts/\(id)"))
      await self.model.load()
      if !isNew {
        self.page = .removed(
          Removed(service: service, part: one?.name, label: label, accounts: accounts))
      } else if let one {
        self.page = .said(ConnectionWords.partRemoved(service, one.name))
      } else {
        self.close()
      }
    }
  }

  /// A connector that the owner has signed and connected nothing with. It comes back with a new signature alone.
  func removeService() async {
    guard let service, service.canRemove == true else { return }
    await run {
      _ = try await self.host.now(Mutation(kind: .other, route: "DELETE /accounts/\(service.id)"))
      await self.model.load()
      self.close()
    }
  }

  /// The Mac still ends the access at the service, and the list says so too.
  func isRemoving(_ removed: Removed) -> Bool {
    let rows = model.answer?.accounts ?? []
    return rows.contains { row in
      removed.accounts.contains(row.id)
        || (row.parts ?? []).contains { removed.accounts.contains($0.id) }
    }
  }

  /// Deleting for good takes the owner's signature. The sheet for it comes when this one is gone.
  func forget(_ removed: Removed) {
    guard host.canApprove else {
      return show(.trouble(Trouble(sentence: Words.problem(WorkspaceError.cannotApprove))))
    }
    after = .sign(
      .purge(
        OwnerPurge(
          expiresAt: 0, epoch: 0, deviceId: "", nonce: "",
          refs: removed.accounts.map(OwnerWords.readFrom)), of: removed.account))
    close()
  }

  /// The sheet that shows what goes, and is signed, comes when this one is gone.
  func forget(_ chat: ConnectionChoice) {
    after = MessageAct.purge(chat.id)
    close()
  }

  /// Telegram offers chats to forget. Slack loads its choices only from the Conversations button.
  var showsChats: Bool { row?.service == "telegram" && row?.words == .working }

  /// When the Mac cannot be asked, the sheet says so already, and what was read before stays.
  func readChats() async {
    guard showsChats, let id else { return }
    guard let answer = try? await host.connections(choicesOf: id, conversation: nil) else { return }
    chats = (answer.choices ?? []).filter { $0.kind == "chat" }
  }

  func browse(_ url: URL?) async {
    if let url { _ = await host.browse(url) }
  }

  func openBackup() {
    after = .open(surface: Self.backup, [:])
    close()
  }

  func show(_ page: Page) {
    if page == .conversations { conversationVisit += 1 }
    endSearch()
    (missing, found) = (nil, nil)
    self.page = page
  }
  /// What the app itself found missing, as in a file that is another one.
  func miss(_ sentence: String) { missing = sentence }
  func show(account: AccountId) {
    id = account
    show(.detail)
  }
  func close() { isDone = true }

  /// The sheet is gone.
  func closed() {
    if case .unanswered(let state) = page, let id {
      let host = host
      // It ends by itself after ten minutes, so nobody waits for this.
      Task {
        _ = try? await host.now(
          .connection(id, "oauth/finish", ["state": .string(state), "error": .string("closed")]))
      }
    }
    guard let after else { return }
    self.after = nil
    let (stage, id) = (stage, comesBack ? id : nil)
    Task {
      await stage.perform(after, card: nil)
      guard let id else { return }
      await stage.signingEnds()
      await stage.perform(
        .open(surface: ConnectionsSurface.id, ConnectionsSurface.repairing(id)), card: nil)
    }
  }

  // MARK: The way

  /// Whatever the daemon says comes next.
  private func go(on row: ConnectionView) async throws {
    // Whatever waits for a signature comes before the sign-in that needs it.
    if row.pendingId != nil { return try await lookAtWhatWaits() }
    if row.isSite { return try await openSite() }
    let service = model.service(of: row)
    switch row.next {
    // What macOS allows on the owner's own Mac is found out there, so nobody has to press "Check" first.
    case .guide where service?.signIn == .macPermission, .mac: try await look()
    case .guide, .signature:
      // The daemon still names the signing step until we check it after the signature.
      let isSigned = row.step.flatMap { service?.guide?.kind(at: $0) } == .sign
      if isSigned || (row.next == .signature && row.step == nil) {
        try await look()
      } else {
        show(.guide)
      }
    case .key: show(.key)
    case .resume: show(.detail)
    // A page of a site is opened above. Nothing else is signed in there.
    case .code, .liveView, .unknown: show(.trouble(Trouble(sentence: sentence("not_supported"))))
    // A choice of an earlier sheet is gone with it, so the owner signs in again.
    case .signIn, .choose, nil:
      switch service?.signIn {
      case .oauth: try await signIn(row.id, use: nil)
      case .key: show(.key)
      default: try await look()
      }
    }
  }

  private func signIn(_ id: AccountId?, use: OAuthStartRequest.Use?) async throws {
    guard let id, let service else { return }
    if row?.isSite == true { return try await openSite() }
    last = (id, use)
    // The way back is open before anything starts (rule 5).
    let back = service.redirect == .loopback ? await Loopback.open(on: ports) : nil
    defer { back?.close() }
    if service.redirect == .loopback, back == nil {
      return show(
        .trouble(Trouble(sentence: ConnectionWords.noWayBack(service.name), act: .tryAgain)))
    }
    // The owner may leave for a code in another app, and the system closes the way back meanwhile.
    let watching = Task { await Compat.eachReturn { await back?.reopen() } }
    defer { watching.cancel() }
    show(.waiting)
    var body: JSONObject = ["redirect": .object(Self.redirect(back))]
    if let use { body["use"] = .string(use.rawValue) }
    let start = try await host.now(.connection(id, "oauth/start", body)).read(OAuthStart.self)
    guard let url = URL(string: start.url), url.scheme == "https" || Self.isLocal(url) else {
      throw DaemonError.unreadable
    }
    if let site = StrangeAddress(url.host() ?? ""), !passed.contains(site) {
      return show(.strange(site))
    }
    back?.expect(start.state, home: Self.home)
    var found: SignInReturn?
    do {
      let landed = try await host.consent(url, callbackScheme: Self.scheme)
      found = back?.answer ?? SignInReturn(at: landed)
    } catch {
      // The answer may have come before the window was closed.
      found = back?.answer
    }
    guard let answer = found else { return show(.unanswered(state: start.state)) }
    var fields: JSONObject = ["state": .string(answer.state)]
    if let error = answer.error {
      fields["error"] = .string(error)
    } else {
      fields["code"] = answer.code.map(JSONValue.string)
      fields["iss"] = answer.iss.map(JSONValue.string)
    }
    settle(try await finish(fields))
  }

  /// The Mac opens the page of the site, and the sheet that signs in there comes when this one is gone. The same page
  /// comes back when it waits already.
  private func openSite() async throws {
    guard let id else { return }
    show(.waiting)
    let answer = try await host.openSite(id)
    // The owner did not want to wait. The card is in the talk, and nothing opens by itself any more.
    guard !isDone else { return }
    settle(answer)
  }
  var isOpeningSite: Bool { page == .waiting && row?.isSite == true }

  private static func redirect(_ back: Loopback?) -> JSONObject {
    back.map { ["kind": .string("loopback"), "port": .integer(Int64($0.port))] }
      ?? ["kind": .string("app_scheme")]
  }

  /// The callback scheme of both apps, and the address that brings a browser back to them.
  private static let scheme = "xinubot"
  private static let home = URL(string: "\(scheme)://signed-in")!
  /// Only a stand-in in a test lives there.
  private static func isLocal(_ url: URL) -> Bool {
    url.scheme == "http" && url.host() == "127.0.0.1"
  }

  private func finish(_ fields: JSONObject) async throws -> SignInAnswer {
    guard let id else { throw DaemonError.unreadable }
    do {
      let answer = try await host.now(.connection(id, "oauth/finish", fields))
        .read(SignInAnswer.self)
      await model.load()
      return answer
    } catch  where error is NoWord || error is TransportError {
      // The answer got lost. When the connection works, it is asked for its proof once more (rule 48).
      try await loadOnceBack()
      guard row?.words == .working else { throw TransportError.hostSilent }
      return try await host.now(.connection(id, "reauth", ["mode": .string("check")]))
        .read(SignInAnswer.self)
    }
  }

  /// Nobody knows yet whether the Mac did it, so nothing may say that it was not done.
  private struct NotHeard: Error {}

  /// The link may be a moment in coming back.
  private func loadOnceBack() async throws {
    for _ in 0..<Self.looks {
      await model.load()
      if model.problem == nil { return }
      try await clock.sleep(for: Self.betweenLooks)
    }
    throw NotHeard()
  }
  /// Together 20 seconds.
  private static let looks = 40
  private static let betweenLooks: Duration = .milliseconds(500)

  private struct Looked: Decodable {
    let status: String
    let missing: String?
    let found: String?
    let url: String?
  }

  private func look() async throws {
    guard let id else { return }
    let isGuide = page == .guide
    if !isGuide { page = .waiting }
    let answer = try await host.now(.connection(id, "reauth", ["mode": .string("check")]))
    let looked = try answer.read(Looked.self)
    await model.load()
    switch looked.status {
    case "step":
      page = .guide
      (missing, found) = (looked.missing, looked.found)
      // It stays for the steps after it, which lead to the same place.
      if let page = looked.url.flatMap({ URL(string: $0) }) { ownPage = page }
      if service?.id == "apple_notes", let step = row?.step, step.n == step.of {
        try await chooseNotes(id)
      }
    // The set-up is done, and the sign-in follows by itself. Where the guide has asked for the key, that is tried.
    case "ready":
      if isGuide, service?.signIn == .key {
        try await look()
      } else if let row {
        try await go(on: row)
      }
    default: settle(try answer.read(SignInAnswer.self))
    }
  }

  private func post(_ values: [String: String]) async throws {
    guard let id else { return }
    for (entry, value) in values.sorted(by: { $0.key < $1.key }) {
      _ = try await host.now(
        Mutation(
          kind: .other, route: "POST /secrets/connector.\(id)",
          body: ["entry": .string(entry), "value": .string(value)]))
    }
  }

  private func settle(_ answer: SignInAnswer) {
    wanted = nil
    switch answer.status {
    case .pendingIdentity: show(.choice(answer))
    case .connected:
      guard let proof = answer.proof else { return row == nil ? close() : show(.detail) }
      show(.connected(account: proof.account, item: proof.item))
    case .onPage:
      guard let card = answer.card, let site = answer.site, let id else { return show(.detail) }
      after = SiteAsk(card: card, account: id, site: site).sheet
      close()
    case .unknown: show(.detail)
    }
  }

  private func lookAtWhatWaits() async throws {
    // Even a pending sheet left by an earlier version must go through the owner's choices.
    if service?.id == "apple_notes", let id { return try await chooseNotes(id) }
    guard let row, let settings = row.settings else {
      return show(row?.step == nil ? .detail : .guide)
    }
    let choices: ToolChoices
    do {
      // One without tools has only the change that waits.
      choices = try ToolChoices(
        try await host.policy(), of: settings, waiting: row.pendingId)
    } catch is ToolChoices.Unreadable {
      return show(.trouble(Trouble(sentence: ConnectionWords.unreadable)))
    }
    if choices.waiting.isEmpty, let change = choices.change { return sign(change, choices) }
    guard !choices.tools.isEmpty else { return show(.said(ConnectionWords.noTools(name))) }
    tools = choices
    show(.tools)
  }

  private func sign(_ change: PolicyNow.Change, _ choices: ToolChoices) {
    signNext(
      PolicyPendingAnswer(
        pendingId: change.pendingId, diff: change.diff, diffDigest: change.diffDigest,
        policyVersion: change.policyVersion ?? choices.policyVersion,
        automations: change.automations))
  }

  private func sign(_ key: String, value: Bool) async throws {
    try await sign([PolicyNow.Item(kind: "thing_setting", key: key, value: .bool(value))])
  }

  private func sign(_ items: [PolicyNow.Item]) async throws {
    guard host.canApprove else { throw WorkspaceError.cannotApprove }
    let all = items.map { item in
      JSONValue.object([
        "kind": .string(item.kind), "key": .string(item.key), "value": item.value,
      ])
    }
    let pending = try await host.now(
      Mutation(
        kind: .other, route: "POST /policy/pending", body: ["items": .array(all)])
    ).read(PolicyPendingAnswer.self)
    await model.load()
    if pending.inForce == true {
      page = .detail
      return
    }
    signNext(pending)
  }

  /// The one sheet that signs comes when this one is gone.
  private func signNext(_ pending: PolicyPendingAnswer) {
    after = .sign(
      .owner(
        .policy(
          OwnerPolicy(
            expiresAt: 0, epoch: 0, deviceId: "", nonce: "", pendingId: pending.pendingId,
            diffDigest: pending.diffDigest, policyVersion: pending.policyVersion,
            automations: pending.automations))))
    close()
  }

  // MARK: What went wrong

  /// One thing at a time. A refusal with a reason becomes its sentence, and anything else the usual one.
  private func run(_ work: () async throws -> Void) async {
    guard !isBusy else { return }
    isBusy = true
    defer { isBusy = false }
    do { try await work() } catch is CancellationError {} catch {
      await model.load()
      guard case DaemonError.refused(let body) = error, let reason = body.details?["reason"]?.text
      else {
        let sentence = error is NotHeard ? ConnectionWords.notHeard : Words.problem(error)
        return show(.trouble(Trouble(sentence: sentence, act: row.map { _ in .tryAgain })))
      }
      // Only the Mac knows why a page of a site cannot open now, and it says so in a sentence.
      if row?.isSite == true, SiteWords.saidByTheMac.contains(reason), !body.message.isEmpty {
        return show(.trouble(Trouble(sentence: body.message)))
      }
      refused(reason, body.details ?? [:])
    }
    wanted = nil
  }

  private func refused(_ reason: String, _ details: JSONObject) {
    if reason == "finished" {
      let sentence = row?.on.map(ConnectionWords.finishedOn) ?? ConnectionWords.tooLong
      return show(.trouble(Trouble(sentence: sentence)))
    }
    if reason == "more_access_needed", details["kept"] != nil {
      let part = part(details["part"]?.text)
      return show(
        .trouble(
          Trouble(
            sentence: ConnectionWords.notAllowedNow(name, part?.name ?? "this"),
            act: part.map { .allow($0.id) })))
    }
    // A refusal for one part while the rest works is not a refusal of the connection.
    trouble(about: reason, details)
  }

  private func part(_ service: String?) -> ConnectionPart? {
    row?.parts?.first { $0.service == service || $0.id == wanted }
  }

  private func trouble(about reason: String, _ details: JSONObject = [:]) {
    // Nobody has set this service up yet. After a refusal the owner reads first why it needs a set-up of its own.
    if reason == "setup_incomplete", row?.step != nil, details["accountId"]?.text == id {
      return show(.guide)
    }
    show(
      .trouble(Trouble(sentence: sentence(reason, details), act: act(for: reason, details))))
  }

  func sentence(_ reason: String, _ details: JSONObject = [:]) -> String {
    if row?.isSite == true, let own = SiteWords.connection(reason, name) { return own }
    let known = details["accountId"]?.text.flatMap { model.row($0) }
    var about = ConnectionWords.About(service: name)
    about.isOnMac = service?.signIn == .macPermission
    // The account whose set-up was tried for this one.
    let first = model.connected.first { $0.service == row?.service && $0.id != id }
    about.account = (reason == "setup_incomplete" ? first : known)?.label ?? ""
    about.space = known.flatMap { $0.space == row?.space ? nil : $0.space }
    let part = row?.parts?.first { $0.reason == reason }
    let asks = service?.parts?.first { $0.id == part?.service }?.can.asks ?? service?.can?.asks
    about.ask = asks.flatMap { $0.isEmpty ? nil : ConnectionWords.list($0, .or) }
    about.since = row?.lastSync.map { Words.moment(Date(millis: $0), now: host.now()) }
    about.hasEntries = (service?.entries?.count ?? 0) > 1
    about.wants = (service?.entries ?? []).filter { $0.optional != true && $0.default == nil }.map(
      \.label)
    about.keeps = row?.words == .working
    // Without a row nothing began.
    about.isNew = row.map { $0.words == .notFinished } ?? true
    about.leadsTo = row?.leadsTo
    return ConnectionWords.reason(reason, about)
  }

  func act(for reason: String, _ details: JSONObject = [:]) -> Act? {
    switch reason {
    case "denied_by_owner": .tryAgain
    case "more_access_needed":
      (row?.parts?.first { $0.reason == reason }?.id ?? id).map(Act.allow)
    case "access_unknown": .checkAgain
    case "admin_must_approve":
      .administrator(
        (row?.parts ?? []).filter { $0.reason == reason }.map { Blocked(id: $0.id, name: $0.name) })
    case "already_connected": details["accountId"]?.text.map(Act.show)
    case "setup_incomplete": .startSetup
    case "client_not_accepted": row?.step == nil ? .tryAgain : .seeWhy
    case "server_unreachable", "turned_away", "bad_answer", "interrupted", "folder_closed": .tryNow
    case "no_server", "moved": row?.address == nil ? .remove : .changeAddress
    case "files_changed": .remove
    case "key_missing", "key_rejected": row?.isSite == true ? .signIn : .enterKey
    case "restore_not_proven", "drill_overdue": canOpenBackup ? .openBackup : nil
    case "host_permission" where service?.signIn == .macPermission: .checkAgain
    case "not_supported", "not_available", "host_permission", "issuer_changed": nil
    default: .signIn
    }
  }
}

extension JSONValue {
  fileprivate var text: String? { if case .string(let text) = self { text } else { nil } }
}

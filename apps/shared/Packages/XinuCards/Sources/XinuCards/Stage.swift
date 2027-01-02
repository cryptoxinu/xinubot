import Foundation
import Observation
import XinuCompat
import XinuPlatform
import XinuProtocol
import XinuStore
import XinuSync

/// The part of the open app that an action can reach.
@MainActor
public protocol StageHost: AnyObject {
  var link: LinkState { get }
  var canApprove: Bool { get }
  /// Nil while no device is paired, as in a picture.
  var thisDevice: DeviceId? { get }
  /// What the owner calls a device, or nil for one that nobody can name now.
  func name(of device: DeviceId) async -> String?
  func queue(_ mutation: Mutation) async throws
  /// What became of it in the outbox, now and at every change. Nil when it is not there, as when it has been taken.
  func waiting(_ mutation: Mutation) -> AsyncStream<OutboxItem?>
  func now(_ mutation: Mutation) async throws -> JSONValue
  /// What a screen asks for and nothing keeps.
  func read(_ path: String) async throws -> Data
  func atHome(_ mutation: Mutation) async throws
  /// Signs this one act and sends it for that card.
  func open(_ opening: HouseOpening, for card: CardId) async throws
  /// An answer from before the last pairing: it goes only when the owner says so once more.
  func sendAgain(_ item: String) async throws
  func discard(_ item: String) async throws
  func blob(_ sha: Sha256) async throws -> Data
  /// A view as it was read last, without asking the daemon.
  func keptView(_ id: ViewId) async -> ViewCopy?
  /// Reads a view and keeps it: the revision that is named, or the newest.
  func view(_ id: ViewId, rev: Int?, in thread: ThreadId) async throws -> ViewAnswer
  func keep(state: JSONObject, of view: ViewId) async
  /// What the owner has begun to write on a card, as this device kept it. Nil: nothing.
  func halfWritten(on card: CardId) async -> JSONObject?
  func keep(halfWritten words: JSONObject?, on card: CardId) async
  /// The newest revision that the daemon told of, now and at every change. Nil: this device keeps none of it, or no more.
  func revisions(of view: ViewId) -> AsyncStream<Int?>
  /// The views that the owner keeps, now and at every change. Nil: the daemon never gave a list of them.
  func keptViews() -> AsyncStream<[KeptView]?>
  /// How often this device heard that words were removed, by an event or by a snapshot. What was read before the last time
  /// can still have them, so no page shows it any more.
  var purges: Int { get }
  /// This device may have missed a removal and does not know yet. Nothing that was read before is shown until it does.
  var isUnsure: Bool { get }
  /// How often the log of the daemon was jumped over. What changed in between came as no event, so a page reads again.
  var jumps: Int { get }
  /// A list as a page read it last, also before this start. `copy(of:as:)` and `readList` are for the pages.
  func storedList(_ name: String) async -> ListCopy?
  /// Taken before a list is asked for, and given its answer to keep. Nil: this device keeps none.
  func listKeeper(_ name: String) async -> ListKeeper?
  /// For what is shown without a tap. A large file is not loaded: `AnswerTooLarge`.
  func unaskedBlob(_ sha: Sha256) async throws -> Data
  /// The same when they are on this device already, and nil otherwise.
  func ownFile(_ sha: Sha256) async -> Data?
  /// A file of its own for the viewer of the system, for as long as that is open.
  func viewerCopy(_ data: Data, named name: String) async throws -> URL
  /// Sends one file that the owner picked to the Mac, and says which it is.
  func handOver(_ picked: URL) async throws -> Sha256
  /// The app was locked. What was begun before gives nothing away after it.
  var isOver: Bool { get }
  func browse(_ url: URL) async -> Bool
  /// False: a text can only be taken along to Messages, and not filled in there.
  var fillsInMessages: Bool { get }
  func compose(_ request: ComposeRequest) async -> ComposeResult
  func updateStatus() async throws -> UpdateStatus
  /// Goes up when the Mac said something new about its version.
  var updates: Int { get }
  /// Somebody could see the app. A screen that nobody can see asks for nothing.
  var isInSight: Bool { get }
  /// The parts that are on trial, with their switches.
  func features() async throws -> [FeatureState]
  /// A suggestion that waits, or nil when it was answered.
  func suggestion(_ id: ProposalId) async throws -> ProposalRecord?
  /// What a bot can do, and one thing of it as a note.
  func tasks(of bot: Slug) async throws -> TaskList
  func task(_ name: Slug, of bot: Slug) async throws -> TaskNote
  /// What was changed in a row of a tracker, the newest first. `after` gives what is older than that revision.
  func history(of record: RecordId, after: Int?) async throws -> RecordHistoryAnswer
  /// The newest restore of the Mac, and how much of what this device had seen did not come back with it.
  func restore() async throws -> RestoreView?
  func entriesLost(by restore: RestoreView) -> Int?
  /// What this device says was removed, and that Mac could not check.
  func openLedger() async throws -> [ClientEntry]
  /// Sets the notice of a timer that the owner started. The first one asks whether the app may. False: it will not ring.
  func ring(_ id: String, title: String, body: String, at date: Date) async -> Bool
  func silence(_ ids: [String]) async
  /// The timers that did not ring yet.
  func ringing() async -> [String]
}

/// A picture and a test have nothing that rings, and no Mac that takes a file.
extension StageHost {
  public func handOver(_ picked: URL) async throws -> Sha256 { throw TransportError.hostSilent }
  public func ring(_ id: String, title: String, body: String, at date: Date) async -> Bool { false }
  public func silence(_ ids: [String]) async {}
  public func ringing() async -> [String] { [] }
}

/// Nor has it a house.
extension StageHost {
  public func open(_ opening: HouseOpening, for card: CardId) async throws {
    throw WorkspaceError.cannotApprove
  }
}

/// A host without a store keeps no list.
extension StageHost {
  public var purges: Int { 0 }
  public var isUnsure: Bool { false }
  public var jumps: Int { 0 }
  public var isOver: Bool { false }
  public func storedList(_ name: String) async -> ListCopy? { nil }
  public func listKeeper(_ name: String) async -> ListKeeper? { nil }
}

/// False: words were removed since the list was asked for, so it is not kept and has to be read again.
public typealias ListKeeper = @MainActor (ListCopy) async -> Bool

/// What a page has read, and up to which removal it is clean. A page shows it only while its host
/// says `isClean(purges)`.
public struct ListRead<List: Sendable>: Sendable {
  public let list: List
  public let readAt: Millis
  public let purges: Int

  public init(list: List, readAt: Millis, purges: Int) {
    (self.list, self.readAt, self.purges) = (list, readAt, purges)
  }
}

extension StageHost {
  /// Whether what was read at this count of removals can still be shown.
  public func isClean(_ purges: Int) -> Bool { !isUnsure && self.purges == purges }

  /// A list as this device kept it. It is a copy, and nothing is signed, started or stopped by it.
  public func copy<List: Decodable & Sendable>(
    of name: String, as type: List.Type
  ) async -> ListRead<List>? {
    let before = purges
    guard let copy = await storedList(name), let list = await copy.opened(as: type),
      isClean(before)
    else { return nil }
    return ListRead(list: list, readAt: copy.readAt, purges: before)
  }

  /// Reads a list and keeps it under this name. `at`: when it is asked for. An answer that a removal has overtaken is
  /// thrown away and asked for again.
  public func readList<List: Codable & Sendable>(
    _ name: String, at: Millis, _ read: @MainActor () async throws -> List
  ) async throws -> ListRead<List> {
    while true {
      try Task.checkCancellation()
      let before = purges
      let keep = await listKeeper(name)
      let list = try await read()
      guard purges == before else { continue }
      if let keep, let copy = await ListCopy.written(list, readAt: at) {
        guard purges == before, await keep(copy) else { continue }
      }
      guard purges == before else { continue }
      return ListRead(list: list, readAt: at, purges: before)
    }
  }
}

extension Workspace: StageHost {
  public var updates: Int { news.updates }
  public var thisDevice: DeviceId? { deviceId }
  public func queue(_ mutation: Mutation) async throws { try await outbox.enqueue(mutation) }
  public func waiting(_ mutation: Mutation) -> AsyncStream<OutboxItem?> {
    store.observeWaiting(mutation)
  }
  public func open(_ opening: HouseOpening, for card: CardId) async throws {
    try await open(
      opening.part, named: opening.name, opening.setting, reason: opening.reason, card: card)
  }
  public func keptView(_ id: ViewId) async -> ViewCopy? { try? await store.view(id) }
  public func keep(state: JSONObject, of view: ViewId) async {
    try? await store.keepState(state, of: view)
  }
  public func halfWritten(on card: CardId) async -> JSONObject? {
    try? await store.halfWritten(on: card)
  }
  public func keep(halfWritten words: JSONObject?, on card: CardId) async {
    try? await store.keep(halfWritten: words, on: card)
  }
  public func revisions(of view: ViewId) -> AsyncStream<Int?> { store.observeRevision(of: view) }
  public func keptViews() -> AsyncStream<[KeptView]?> { store.observeKeptViews() }
  public var purges: Int { news.library.purges }
  public var isUnsure: Bool { news.isUnsure }
  public var jumps: Int { news.jumps }
  public func storedList(_ name: String) async -> ListCopy? { try? await store.list(name) }
  public func listKeeper(_ name: String) async -> ListKeeper? {
    guard let asked = try? await store.link() else { return nil }
    // One that cannot be written is shown all the same.
    return { [store] in (try? await store.keepList($0, as: name, asked: asked)) ?? true }
  }
  public func sendAgain(_ item: String) async throws { try await outbox.resend(item) }
  public func discard(_ item: String) async throws { try await outbox.discard(item) }
  /// A large file takes a while to write, so it is done beside the main actor.
  @concurrent nonisolated public func viewerCopy(
    _ data: Data, named name: String
  ) async throws -> URL {
    try store.viewerCopy(data, named: name)
  }
}

public struct SurfaceRoute: Hashable, Identifiable, Sendable {
  public let surface: String
  public let parameters: [String: String]
  public var id: Self { self }

  public init(surface: String, parameters: [String: String] = [:]) {
    self.surface = surface
    self.parameters = parameters
  }
}

/// What the owner wants to change of the rules: one that asked, with what it asked about, a limit or a permission.
/// Opening it changes nothing.
public enum RuleAsk: Hashable, Sendable {
  public struct Rule: Hashable, Sendable {
    /// As the daemon names them: "mode.ask", "floor.first_contact". A card can name more than one.
    public let ids: [String]
    public let bot: Slug?
    public let space: Slug?
    /// Tool and operation: "calendar.create".
    public let act: String?

    public init(ids: [String], bot: Slug? = nil, space: Slug? = nil, act: String? = nil) {
      (self.ids, self.bot, self.space, self.act) = (ids, bot, space, act)
    }
  }
  case rule(Rule)
  /// As the signed body names it. That of one task says which task, and how much it is now.
  case limit(String, run: RunId? = nil, now: Int? = nil)
  case grant(String)

  /// As a notice names it. Nil when it names none of them.
  public init?(_ values: [String: String]) {
    if let rule = values["rule"], !rule.isEmpty {
      self = .rule(
        Rule(ids: [rule], bot: values["bot"], space: values["space"], act: values["act"]))
    } else if let limit = values["limit"], !limit.isEmpty {
      self = .limit(limit, run: values["run"], now: values["ceilingMicro"].flatMap { Int($0) })
    } else if let grant = values["grant"], !grant.isEmpty {
      self = .grant(grant)
    } else {
      return nil
    }
  }
}

public struct SigningItem: Identifiable, Sendable {
  public let id = UUID()
  public let request: SigningRequest
  public let card: CardRecord?

  public init(request: SigningRequest, card: CardRecord?) {
    (self.request, self.card) = (request, card)
  }
}

/// What a screen leaves for the field of the open talk with a bot. The owner ends the sentence and sends it.
public struct Wish: Equatable, Sendable {
  public let bot: Slug
  /// A draft for a new talk must not land in another open talk with the same bot.
  public let thread: ThreadId?
  public let words: String
  /// The task that the words are about. It stands above the field and in front of what is sent.
  public let about: String?

  public init(bot: Slug, thread: ThreadId? = nil, words: String = "", about: String? = nil) {
    self.bot = bot
    self.thread = thread
    self.words = words
    self.about = about
  }
}

public struct LinkPrompt: Identifiable, Equatable {
  public let url: URL
  public var id: URL { url }
}

/// What was just done, in one line with a way back. It stands for some seconds where the owner is.
public struct DoneLine: Identifiable, Equatable, Sendable {
  public let id = UUID()
  public let words: String
  public let undo: Mutation?

  public init(_ words: String, undo: Mutation? = nil) { (self.words, self.undo) = (words, undo) }
}

/// Runs what an action asks for and holds what lies over the thread: the signing sheet, a screen, a question.
@MainActor @Observable
public final class Stage {
  public nonisolated static let cardSurface = "card"
  public nonisolated static let folderSurface = "shared-folder"
  public nonisolated static let ruleSurface = "rule"

  public let catalog: Catalog
  @ObservationIgnored public let host: any StageHost
  public private(set) var signing: SigningItem?
  public var surface: SurfaceRoute?
  /// A card opened as a sheet, and the talk that a link named for it.
  public private(set) var opened: CardId?
  public private(set) var openedThread: ThreadId?
  /// A card opened as a page. The shell of the app takes it from here and gives it a place.
  public var page: CardId?
  /// The same for a screen that is no card.
  public var pageSurface: SurfaceRoute?
  /// A kept view opened from a screen. It gets the same place as from Home.
  public var pageView: ViewId?
  /// A rule to change. The shell of the app takes it from here and gives it a place.
  public var rule: RuleAsk?
  public var link: LinkPrompt?
  /// It waits here until the talk with that bot takes it.
  public var wish: Wish?
  /// A talk that a screen leads to. The frame of the app goes there and takes it.
  public var talk: ThreadId?
  /// One sentence about an action that failed.
  public var problem: String?
  /// One line about an action that held at once.
  public var done: DoneLine?
  /// Cards whose action is on its way right now.
  public private(set) var busy: Set<CardId> = []

  /// The copies that may have gone and that the owner has read of, by the draft they want to open all the same.
  @ObservationIgnored var earlier: [CardId: (rev: Int, ids: [String])] = [:]
  /// Messages, while it is open over the app.
  @ObservationIgnored var composing: Task<Void, Never>?

  @ObservationIgnored private var shared: [String: Weak] = [:]

  /// What goes on while no screen shows it.
  @ObservationIgnored private var kept: [String: AnyObject] = [:]

  private struct Weak { weak var object: AnyObject? }

  public init(host: any StageHost, catalog: Catalog) {
    self.host = host
    self.catalog = catalog
  }

  /// The one object of this name, for as long as somebody holds it. A card in the talk and its page show the same
  /// thing, and what the owner changes in one stands in the other.
  public func one<Object: AnyObject>(_ name: String, _ make: () -> Object) -> Object {
    if let found = shared[name]?.object as? Object { return found }
    let object = make()
    shared = shared.filter { $0.value.object != nil }
    shared[name] = Weak(object: object)
    return object
  }

  /// The one object of this name, for as long as the app is open with this device.
  public func lasting<Object: AnyObject>(_ name: String, _ make: () -> Object) -> Object {
    if let found = kept[name] as? Object { return found }
    let object = make()
    kept[name] = object
    return object
  }

  /// The whole card, on a screen of its own.
  public func open(_ card: CardRecord) {
    if catalog.load(card)?.opensAsPage == true { page = card.id } else { open(card.id) }
  }

  public func perform(_ effect: ActionEffect, card: CardRecord?) async {
    if let card {
      guard busy.insert(card.id).inserted else { return }
    }
    defer { if let card { busy.remove(card.id) } }
    do { try await run(effect, card: card) } catch is CancellationError {} catch {
      problem = Words.problem(error)
    }
  }

  private func run(_ effect: ActionEffect, card: CardRecord?) async throws {
    switch effect {
    case .answer(let body):
      guard let card else { return }
      let stopsOpinion = card.isSecondOpinion && body.action == NoticeAction.undo.rawValue
      let mutation = Mutation(
        kind: stopsOpinion ? .cancel : .answer, route: "POST /cards/\(card.id)/answer",
        body: ["answer": body.answer], threadId: card.threadId, cardId: card.id)
      if stopsOpinion {
        // Only the updated notice can say whether the other model had already been asked.
        guard card.state == .open else { throw WorkspaceError.askedNoLonger }
        guard host.link.isLive else { throw TransportError.hostSilent }
        _ = try await host.now(mutation)
      } else {
        try await host.queue(mutation)
      }
    case .queue(let mutation): try await host.queue(mutation)
    case .sendAgain(let item): try await host.sendAgain(item)
    case .discard(let item): try await host.discard(item)
    case .now(let mutation, let request):
      do { _ = try await host.now(mutation) } catch DaemonError.refused(let body)
        where body.code == .needsApproval && request != nil
      {
        if let request { sign(Self.rule(request, body), card) }
      }
    case .atHome(let mutation): try await host.atHome(mutation)
    case .openAtHome(let opening):
      if let card { try await host.open(opening, for: card.id) }
    case .openInMessages(let rev):
      if let card { try await open(card, rev: rev, in: .messages) }
    case .openOnX(let rev):
      if let card { try await open(card, rev: rev, in: .x) }
    case .copy(let words):
      Compat.copy(words)
      done = DoneLine("Copied")
    case .sign(let request): sign(request, card)
    case .open(Self.cardSurface, let parameters):
      if let card, card.id == parameters["id"] ?? card.id {
        open(card)
      } else {
        open(parameters["id"])
      }
    case .open(Self.folderSurface, _): pageSurface = SurfaceRoute(surface: Self.folderSurface)
    case .open(Self.ruleSurface, let parameters): rule = RuleAsk(parameters)
    case .open(let surface, let parameters):
      guard catalog.hasSurface(surface) else { return }
      // On the phone both are sheets, and one of them goes before the other comes.
      open(nil)
      let route = SurfaceRoute(surface: surface, parameters: parameters)
      if catalog.opensAsPage(surface) { pageSurface = route } else { self.surface = route }
    case .system(let action):
      // One effect may follow, and only one, so that no chain can grow behind the owner's back.
      guard let next = try await action.run() else { return }
      if case .system = next { return }
      try await run(next, card: card)
    }
  }

  /// A suggestion that is a change of the rules is signed as one. The sheet reads the rest of it from the daemon.
  private static func rule(_ request: SigningRequest, _ refusal: ErrorBody) -> SigningRequest {
    guard case .string(let id)? = refusal.details?["pendingId"],
      case .owner(.proposal(let proposal)) = request
    else { return request }
    return .owner(
      .policy(
        OwnerPolicy(
          expiresAt: 0, epoch: 0, deviceId: "", nonce: "", pendingId: id,
          diffDigest: proposal.diffDigest, policyVersion: 0)))
  }

  private func sign(_ request: SigningRequest, _ card: CardRecord?) {
    if signing == nil { signing = SigningItem(request: request, card: card) }
  }

  public func endSigning() { signing = nil }

  /// Returns once no signing sheet is open.
  public func signingEnds() async {
    while signing != nil {
      await withCheckedContinuation { go in
        withObservationTracking {
          _ = signing
        } onChange: {
          go.resume()
        }
      }
      // The change is told right before it is made.
      await Task.yield()
    }
  }

  /// A card as a sheet, or none.
  public func open(_ card: CardId?, in thread: ThreadId? = nil) {
    (opened, openedThread) = (card, thread)
  }

  /// A link in text. It opens after the owner saw its whole address.
  public func follow(_ url: URL) {
    guard signing == nil, WebLink.isAllowed(url) else { return }
    link = LinkPrompt(url: url)
  }
}

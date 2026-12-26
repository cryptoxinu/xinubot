import Foundation
import Observation
import XinuProtocol
import XinuStore
import XinuSync

/// The part of the open app that an action can reach.
@MainActor
public protocol StageHost: AnyObject {
  var link: LinkState { get }
  var canApprove: Bool { get }
  func queue(_ mutation: Mutation) async throws
  func now(_ mutation: Mutation) async throws -> JSONValue
  func atHome(_ mutation: Mutation) async throws
  /// An answer from before the last pairing: it goes only when the owner says so once more.
  func sendAgain(_ item: String) async throws
  func discard(_ item: String) async throws
  func blob(_ sha: Sha256) async throws -> Data
  /// For what is shown without a tap. A large file is not loaded: `AnswerTooLarge`.
  func unaskedBlob(_ sha: Sha256) async throws -> Data
  /// A file of its own for the viewer of the system, for as long as that is open.
  func viewerCopy(_ data: Data, named name: String) async throws -> URL
  func browse(_ url: URL) async -> Bool
  func updateStatus() async throws -> UpdateStatus
  /// What a bot can do, and one thing of it as a note.
  func tasks(of bot: Slug) async throws -> TaskList
  func task(_ name: Slug, of bot: Slug) async throws -> TaskNote
  /// The newest restore of the Mac, and how much of what this device had seen did not come back with it.
  func restore() async throws -> RestoreView?
  func entriesLost(by restore: RestoreView) -> Int?
  /// What this device says was removed, and that Mac could not check.
  func openLedger() async throws -> [ClientEntry]
}

extension Workspace: StageHost {
  public func queue(_ mutation: Mutation) async throws { try await outbox.enqueue(mutation) }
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

public struct SigningItem: Identifiable, Sendable {
  public let id = UUID()
  public let request: SigningRequest
  public let card: CardRecord?
}

/// What a screen leaves for the field of the open talk with a bot. The owner ends the sentence and sends it.
public struct Wish: Equatable, Sendable {
  public let bot: Slug
  public let words: String
  /// The task that the words are about. It stands above the field and in front of what is sent.
  public let about: String?

  public init(bot: Slug, words: String = "", about: String? = nil) {
    self.bot = bot
    self.words = words
    self.about = about
  }
}

public struct LinkPrompt: Identifiable, Equatable {
  public let url: URL
  public var id: URL { url }
}

/// Runs what an action asks for and holds what lies over the thread: the signing sheet, a screen, a question.
@MainActor @Observable
public final class Stage {
  public nonisolated static let cardSurface = "card"

  public let catalog: Catalog
  @ObservationIgnored public let host: any StageHost
  public private(set) var signing: SigningItem?
  public var surface: SurfaceRoute?
  /// A card opened full screen, and the talk that a link named for it.
  public private(set) var opened: CardId?
  public private(set) var openedThread: ThreadId?
  public var link: LinkPrompt?
  /// It waits here until the talk with that bot takes it.
  public var wish: Wish?
  /// One sentence about an action that failed.
  public var problem: String?
  /// Cards whose action is on its way right now.
  public private(set) var busy: Set<CardId> = []

  public init(host: any StageHost, catalog: Catalog) {
    self.host = host
    self.catalog = catalog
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
      try await host.queue(
        Mutation(
          kind: .answer, route: "POST /cards/\(card.id)/answer", body: ["answer": body.answer],
          threadId: card.threadId, cardId: card.id))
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
    case .sign(let request): sign(request, card)
    case .open(Self.cardSurface, let parameters): open(parameters["id"] ?? card?.id)
    case .open(let surface, let parameters):
      guard catalog.hasSurface(surface) else { return }
      self.surface = SurfaceRoute(surface: surface, parameters: parameters)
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

  public func open(_ card: CardId?, in thread: ThreadId? = nil) {
    (opened, openedThread) = (card, thread)
  }

  /// A link in text. It opens after the owner saw its whole address.
  public func follow(_ url: URL) {
    guard signing == nil, WebLink.isAllowed(url) else { return }
    link = LinkPrompt(url: url)
  }
}

import SwiftUI
import XinuPlatform
import XinuProtocol
import XinuStore
import XinuSync

/// One line of `Registrations.swift`.
@MainActor
public struct Registration {
  enum Entry {
    case card(ErasedModule)
    case part(id: String, kind: CardKind, (CardRecord, CardStatus) -> [CardAction])
    case surface(
      id: String, SurfacePlace, isPage: Bool,
      @MainActor ([String: String], SurfaceContext) -> AnyView)
    case line(event: String, @MainActor (JSONObject) -> MessageLine?)
    case notices(
      NoticeCategory, @MainActor (NoticeReply) -> Mutation?,
      atOnce: @MainActor (NoticeReply, any Notifier, Date) async -> [String]?)
    case wake(id: String, @Sendable (Workspace) async throws -> Void)
  }

  let entry: Entry

  public static func card<M: CardModule>(_ module: M.Type) -> Self {
    Self(entry: .card(ErasedModule(module)))
  }

  public static func part<P: CardPart>(_ part: P.Type) -> Self {
    Self(entry: .part(id: P.id, kind: P.kind, { P.actions($0, $1) }))
  }

  public static func surface<S: Surface>(_ surface: S.Type) -> Self {
    Self(
      entry: .surface(id: S.id, S.place, isPage: S.opensAsPage, { AnyView(S.screen($0, $1)) }))
  }

  /// A line under a message, made by an event.
  public static func line<L: MessageLineKind>(_ line: L.Type) -> Self {
    Self(entry: .line(event: L.event, { L.line($0) }))
  }

  public static func notices<N: NoticeKind>(_ kind: N.Type) -> Self {
    Self(
      entry: .notices(
        N.category, { N.mutation($0) }, atOnce: { await N.atOnce($0, $1, now: $2) }))
  }

  public static func wake<W: WakeWork & SendableMetatype>(_ work: W.Type) -> Self {
    Self(entry: .wake(id: W.id, { try await W.run($0) }))
  }
}

/// The types of the modules end here, so that one list can hold them all.
@MainActor
struct ErasedModule {
  let kind: CardKind
  let load: (CardRecord) -> LoadedCard?

  init<M: CardModule>(_ module: M.Type) {
    kind = M.kind
    load = { card in
      guard let model = try? M.model(card) else { return nil }
      return LoadedCard(
        look: M.look, opensAsPage: M.opensAsPage, actions: { M.actions(model, $0) },
        row: { AnyView(M.row(model, $0)) },
        detail: { AnyView(M.detail(model, $0)) })
    }
  }
}

@MainActor
package struct LoadedCard {
  let look: CardLook
  let opensAsPage: Bool
  let actions: (CardStatus) -> [CardAction]
  let row: (CardContext) -> AnyView
  let detail: (CardContext) -> AnyView
}

public enum CatalogError: Error, Equatable {
  case twoModules(String)
  case twoParts(String)
  case twoSurfaces(String)
  case twoLines(String)
  case twoCategories(String)
  case twoWakes(String)
  /// Nothing may add an action to a kind that is signed.
  case partOnSignedKind(String)
}

/// Everything that was registered. Both apps make one at start.
@MainActor
public final class Catalog {
  private var modules: [String: ErasedModule] = [:]
  private var parts:
    [(id: String, kind: CardKind, actions: (CardRecord, CardStatus) -> [CardAction])] = []
  private var surfaces:
    [String: (
      place: SurfacePlace, isPage: Bool,
      screen: @MainActor ([String: String], SurfaceContext) -> AnyView
    )] = [:]
  private(set) var lineKinds: [String: @MainActor (JSONObject) -> MessageLine?] = [:]
  private var noticeKinds:
    [(
      category: NoticeCategory, mutation: @MainActor (NoticeReply) -> Mutation?,
      atOnce: @MainActor (NoticeReply, any Notifier, Date) async -> [String]?
    )] = []
  private(set) var wakes: [String: @Sendable (Workspace) async throws -> Void] = [:]
  public private(set) var problems: [CatalogError] = []

  public init(_ registrations: [Registration]) {
    for registration in registrations { add(registration) }
  }

  /// The first of two wins and the problem is noted.
  private func add(_ registration: Registration) {
    switch registration.entry {
    case .card(let module):
      let kind = module.kind.rawValue
      if modules[kind] == nil { modules[kind] = module } else { problems.append(.twoModules(kind)) }
    case .part(let id, let kind, let actions):
      if [.approval, .grantRenewal, .mandate].contains(kind) {
        problems.append(.partOnSignedKind(id))
      } else if parts.contains(where: { $0.id == id }) {
        problems.append(.twoParts(id))
      } else {
        parts.append((id, kind, actions))
      }
    case .surface(let id, let place, let isPage, let screen):
      if surfaces[id] == nil {
        surfaces[id] = (place, isPage, screen)
      } else {
        problems.append(.twoSurfaces(id))
      }
    case .line(let event, let make):
      if lineKinds[event] == nil {
        lineKinds[event] = make
      } else {
        problems.append(.twoLines(event))
      }
    case .notices(let category, let mutation, let atOnce):
      if noticeKinds.contains(where: { $0.category.id == category.id }) {
        problems.append(.twoCategories(category.id))
      } else {
        noticeKinds.append((category, mutation, atOnce))
      }
    case .wake(let id, let work):
      if wakes[id] == nil { wakes[id] = work } else { problems.append(.twoWakes(id)) }
    }
  }

  /// The rows of the table, as the system wants them at the start of the app.
  public var categories: [NoticeCategory] { noticeKinds.map(\.category) }

  func mutation(for reply: NoticeReply) -> Mutation? {
    let kind = noticeKinds.first { $0.category.id == reply.category }
    guard let kind, kind.category.actions.contains(where: { $0.id == reply.action }) else {
      return nil
    }
    return kind.mutation(reply)
  }

  func atOnce(_ reply: NoticeReply, _ notifier: any Notifier, now: Date) async -> [String]? {
    let kind = noticeKinds.first { $0.category.id == reply.category }
    return await kind?.atOnce(reply, notifier, now)
  }

  /// A test build stops at a wrong list. The owner's build goes on without the second entry.
  public func check() {
    assert(problems.isEmpty, "The registrations are wrong: \(problems)")
  }

  public var kinds: Set<String> { Set(modules.keys) }
  /// The events that put a line under a message.
  public var lineEvents: Set<String> { Set(lineKinds.keys) }

  /// Nil for an unknown kind, a body that cannot be read and a card from the wrong creator. The fallback is shown then.
  package func load(_ card: CardRecord) -> LoadedCard? {
    guard Self.creators(of: card.body).contains(card.createdBy) else { return nil }
    return modules[card.kind]?.load(card)
  }

  /// Who may make which kind (contracts, section 5). `proto/fixtures/card-creators.json` holds the daemon to the same
  /// list, which stores no card of another maker.
  static func creators(of body: CardRecord.Body) -> [CardFields.CreatedBy] {
    switch body {
    // Code hands over what a job has found, what a bot has gathered and what it has to ask.
    case .text, .question, .file, .table, .digest, .view: [.bot, .engine]
    case .progress, .trip, .files, .screenHelp, .secretForm, .redactReview, .fileHandoff, .document:
      [.bot]
    case .draft, .approval, .challenge, .signIn, .proposal, .grantRenewal, .notice, .modelPicker,
      .mandate, .reminder, .house, .errand, .call, .find:
      [.engine]
    case .unknown: []
    }
  }

  /// The actions that are drawn now: none that the state forbids.
  public func actions(_ card: CardRecord, _ status: CardStatus) -> [CardAction] {
    if card.isSecondOpinion, !status.link.isLive || card.state != .open { return [] }
    if status.outbox == .held, status.state == .open, let held = status.held {
      let discard = CardAction(id: "discard", title: "Discard answer", effect: .discard(held))
      if case .question = card.body, Words.heldAnswer(card, status) == nil || load(card) == nil {
        return [discard]
      }
      let send = CardAction(
        id: "send_again", title: "Send again", style: .main, effect: .sendAgain(held))
      return [send, discard]
    }
    guard let loaded = load(card), !status.isWaiting,
      [.open, .expired, .resolved].contains(status.state)
    else { return [] }
    let all =
      loaded.actions(status)
      + parts.filter { $0.kind.rawValue == card.kind }.flatMap { $0.actions(card, status) }
    return switch status.state {
    case .open: all.filter { !$0.afterExpiry || status.draft == .expired }
    case .resolved: all.filter(\.afterAnswer)
    default: all.filter(\.afterExpiry)
    }
  }

  public func hasSurface(_ id: String) -> Bool { surfaces[id] != nil }
  func opensAsPage(_ surface: String) -> Bool { surfaces[surface]?.isPage == true }

  /// Nil for one that nobody registered.
  public func place(of id: String) -> SurfacePlace? { surfaces[id]?.place }

  public func screen(_ route: SurfaceRoute, _ stage: Stage) -> AnyView? {
    surfaces[route.surface]?.screen(route.parameters, SurfaceContext(stage: stage))
  }
}

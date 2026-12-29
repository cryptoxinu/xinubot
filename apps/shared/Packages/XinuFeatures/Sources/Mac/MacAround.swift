import Foundation
import Observation
import XinuCards
import XinuProtocol
import XinuStore
import XinuSync

/// What the app has outside its main window: the item in the menu bar, the quick question and further windows. It lives
/// as long as the app and holds words only while the app is open.
@MainActor @Observable
public final class MacAround {
  public let client: Client
  public let desk: Desk
  public let options: MacOptions
  public private(set) var open: OpenAround?
  /// The last number that was known. It may stand in the menu bar behind the lock, and says nothing but itself.
  public private(set) var needsCount = 0
  /// The pairing is over, or there never was one.
  public private(set) var isUnpaired = false

  /// Handed over by another app and not in a question yet. It waits in memory and nowhere else.
  @ObservationIgnored private var arrivals: [QuickArrival] = []
  @ObservationIgnored private var following: Task<Void, Never>?

  public init(client: Client, desk: Desk, options: MacOptions) {
    (self.client, self.desk, self.options) = (client, desk, options)
  }

  isolated deinit { following?.cancel() }

  /// The app opened, locked itself or lost its pairing.
  public func turn(to session: WindowSession) {
    switch session {
    case .open(let workspace):
      isUnpaired = false
      guard open?.workspace !== workspace else { return }
      following?.cancel()
      let new = OpenAround(workspace: workspace, stage: desk.sharedStage(for: workspace))
      open = new
      following = Task { [weak self] in
        await new.follow { [weak self] in self?.needsCount = $0 }
      }
    case .rest: rest()
    case .forget:
      rest()
      (needsCount, arrivals, isUnpaired) = (0, [], true)
      desk.forget()
    }
  }

  private func rest() {
    following?.cancel()
    (following, open) = (nil, nil)
    // The window does this too, but it may be closed.
    if case .open = client.phase { return }
    desk.rest()
  }

  /// Asks the owner first when the app is locked. False: it stays as it is, and what was handed over waits.
  public func unlock() async -> Bool {
    if open == nil {
      await client.unlock()
      turn(to: WindowSession(client))
    }
    return open != nil
  }

  /// Another app handed something over before the app was open.
  public var hasArrivals: Bool { !arrivals.isEmpty }

  /// Puts the quick question in front, with what another app handed over. False: the app stayed locked.
  public func ask(with arrival: QuickArrival? = nil) async -> Bool {
    if let arrival, !isUnpaired { arrivals.append(arrival) }
    guard await unlock(), let quick = open?.quick else { return false }
    await quick.load()
    let new = arrivals
    arrivals = []
    for one in new { await quick.take(one) }
    return true
  }
}

/// The part of it that belongs to the open app.
@MainActor @Observable
public final class OpenAround {
  public let workspace: Workspace
  let stage: Stage
  let roster: RosterModel
  public let quick: QuickAsk
  /// The answers that are on their way.
  private(set) var outbox: [CardId: OutboxItem] = [:]

  init(workspace: Workspace, stage: Stage) {
    self.workspace = workspace
    self.stage = stage
    roster = RosterModel(workspace: workspace)
    quick = QuickAsk(workspace: workspace, stage: stage, roster: roster)
  }

  /// Everything comes from the store when it changes. Nothing here asks at intervals.
  func follow(count: @escaping @MainActor (Int) -> Void) async {
    await withTaskGroup { group in
      group.addTask {
        for await content in self.workspace.store.observeRoster() {
          await self.roster.take(content)
          await count(self.roster.needsCount)
        }
      }
      group.addTask {
        for await items in self.workspace.store.observeOutbox() { await self.take(items) }
      }
    }
  }

  private func take(_ items: [OutboxItem]) {
    outbox = Dictionary(
      items.filter { $0.mutation.kind != .seen }.compactMap { item in
        item.mutation.cardId.map { ($0, item) }
      }
    ) { $1 }
  }

  func notNow(for card: CardRecord) -> CardAction? {
    stage.notNow(for: card, in: workspace, sent: outbox[card.id])
  }

  /// The list of the bots came from the store.
  public var isKnown: Bool { roster.isLoaded }

  public func isThere(_ window: OwnWindow) -> Bool {
    guard case .thread(let id) = window, roster.isLoaded else { return true }
    return roster.threads[id] != nil
  }
}

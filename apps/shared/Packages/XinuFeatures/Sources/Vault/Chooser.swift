import Foundation
import Observation
import XinuCards
import XinuProtocol
import XinuSync

/// What the owner picks for one item, from the first tap until it holds at the Mac.
@MainActor @Observable
final class Chooser {
  let id: ItemId
  private let desk: VaultDesk
  private let name: (Slug) -> String
  private let bots: [Slug]
  /// Looked at and not in force.
  private(set) var wish: VaultWish?
  private(set) var isBusy = false
  private(set) var problem: String?
  /// What the item was called when it was kept, once the owner was shown it.
  private var former: String?

  /// `bots`: those of the owner, the one they talk to most first.
  init(_ id: ItemId, desk: VaultDesk, bots: [Slug] = [], name: @escaping (Slug) -> String) {
    self.id = id
    self.desk = desk
    self.bots = bots
    self.name = name
  }

  var item: VaultItem? { desk.item(id) }
  private var inForce: VaultWish { item.map(VaultWish.init) ?? VaultWish(choice: .never) }
  var shown: VaultWish { wish ?? inForce }
  var asks: Bool { wish != nil }
  var parts: [VaultWords.Part] {
    VaultWords.sentence(item?.kind ?? .note, shown, name: name)
  }
  /// "Always" without a place would be anywhere, and that is never what the sentence says.
  var canAllow: Bool {
    shown.choice != .always
      || !VaultWords.spots(shown).isEmpty && (shown.everyBot || !shown.bots.isEmpty)
  }
  /// Xinu Host has not answered yet, so bots may still be let in there.
  var isClosing: Bool { item?.closing == true }
  /// Everything that "Allow" would sign, while it is on the screen. Nil when the sentence names all of it already.
  var signs: VaultWords.Signs? {
    guard asks, shown.choice == .always, let item else { return nil }
    return VaultWords.signs(shown, since: item.lastSigned, name: name)
  }

  func pick(_ choice: VaultChoice) {
    guard !isBusy else { return }
    guard choice != inForce.choice else {
      // Returning from a preview only cancels it, even when the item has a reminder.
      guard !asks else { return back() }
      if choice == .ask, desk.content.wereAlways.contains(id) {
        send(inForce, keepingAsk: true)
      } else if isClosing {
        // The tap goes through while it is closing: the owner sees that it does not hold yet.
        send(inForce)
      } else {
        back()
      }
      return
    }
    var next = shown
    next.choice = choice
    // "Always" is for the bot that needs it, never for those that come later as well (VK-17).
    if choice == .always, next.everyBot {
      next.everyBot = false
      next.bots = (item?.lastUse?.bot ?? bots.first).map { [$0] } ?? []
    }
    if choice == .always, item?.kind == .card, next.limit == nil {
      next.limit = VaultWords.firstLimit()
      // The shops where the owner has let it pay before stand there too, so that they need not type them.
      for shop in usedAt { next.place(at: shop) }
      let shops = next.places.compactMap(VaultWords.origin)
      next.limit?.shops = shops.isEmpty ? nil : shops
    }
    change(next)
  }

  /// A tick at a bot. "Every bot" is chosen by its own row alone, and the last tick that goes means "Ask me" (VK-6).
  func tick(_ bot: Slug) {
    var next = shown
    if next.everyBot {
      (next.everyBot, next.bots) = (false, [bot])
    } else if next.bots == [bot] {
      return pick(.ask)
    } else if let index = next.bots.firstIndex(of: bot) {
      next.bots.remove(at: index)
    } else {
      next.bots.append(bot)
    }
    change(next)
  }
  func tickEvery() {
    var next = shown
    (next.everyBot, next.bots) = (true, [])
    change(next)
  }

  // MARK: Where

  /// The shops where the card has paid, by what the Mac wrote down of it.
  private var usedAt: [String] = []
  func used(_ log: [VaultUse]) {
    guard item?.kind == .card else { return }
    usedAt =
      log.filter { $0.end == .done || $0.end == .pending }
      .compactMap { VaultWords.origin($0.place) }.withoutRepeats
  }
  /// The shops that the owner can pick from for the limit of a card.
  var shops: [String] {
    let places = shown.places.compactMap(VaultWords.origin)
    return (places + (shown.limit?.shops ?? []) + usedAt).withoutRepeats
  }

  /// A tick at a shop, as at a bot: "any" goes with its own row, and the last tick that goes means "Ask me".
  func tick(shop: String) {
    var next = shown
    var limit = next.limit ?? CardLimit(currency: VaultWords.firstLimit().currency)
    var shops = limit.shops ?? []
    if let index = shops.firstIndex(of: shop) {
      shops.remove(at: index)
    } else {
      shops.append(shop)
    }
    guard !shops.isEmpty else { return pick(.ask) }
    limit.shops = shops
    next.limit = limit
    if shops.contains(shop) { next.place(at: shop) }
    change(next)
  }
  func anyShop() {
    var next = shown
    next.limit?.shops = nil
    change(next)
  }

  /// A place that the owner adds counts for a card that names its shops as well.
  func add(site origin: String) {
    var next = shown
    next.place(at: origin)
    if let shops = next.limit?.shops { next.limit?.shops = (shops + [origin]).withoutRepeats }
    change(next)
  }
  func remove(place index: Int) {
    var next = shown
    let gone = next.places.remove(at: index)
    if let shop = VaultWords.origin(gone) { next.limit?.shops?.removeAll { $0 == shop } }
    // Without a shop that is left it could pay nowhere, and that is what "Ask me" says.
    if !next.places.isEmpty, VaultWords.spots(next).isEmpty { return pick(.ask) }
    change(next)
  }

  /// What lets bots do less holds at once. What lets them do more is only shown until the owner allows it.
  func change(_ next: VaultWish) {
    guard let item, !isBusy else { return }
    problem = nil
    if next == inForce { return back() }
    if next.isWider(than: item) || next.choice == .always && VaultWords.spots(next).isEmpty {
      wish = next
    } else {
      send(next)
    }
  }

  func back() {
    (wish, problem, former) = (nil, nil, nil)
  }

  func allow() {
    guard let wish, canAllow else { return }
    send(wish)
  }

  /// Said only while "Always" is being picked.
  var risk: String? { shown.choice == .always ? item.flatMap(VaultWords.risk) : nil }

  private func send(_ next: VaultWish, keepingAsk: Bool = false) {
    guard let item, !isBusy else { return }
    (isBusy, problem) = (true, nil)
    Task {
      defer { isBusy = false }
      do {
        if keepingAsk {
          try await desk.keepAsking(item)
        } else {
          try await desk.choose(
            next, for: item, former: former,
            reason: VaultWords.plain(VaultWords.sentence(item.kind, next, all: true, name: name)))
        }
        (wish, former) = (nil, nil)
      } catch WorkspaceError.notSigned {
        // The owner closed the prompt. What they picked stays to be allowed.
      } catch {
        if case VaultProblem.renamed(let name) = error { former = name }
        problem = Words.problem(error)
      }
    }
  }
}

extension VaultWish {
  fileprivate mutating func place(at origin: String) {
    let new = VaultPlace.site(SitePlace(origin: origin))
    if !places.contains(new) { places.append(new) }
  }
}

extension [String] {
  fileprivate var withoutRepeats: [String] {
    var seen: Set<String> = []
    return filter { seen.insert($0).inserted }
  }
}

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
      || !shown.places.isEmpty && (shown.everyBot || !shown.bots.isEmpty)
  }
  /// Xinu Host has not answered yet, so bots may still be let in there.
  var isClosing: Bool { item?.closing == true }
  /// Everything that "Allow" would sign, while it is on the screen. Nil when the sentence names all of it already.
  var signs: VaultWords.Signs? {
    guard asks, shown.choice == .always, let item else { return nil }
    return VaultWords.signs(shown, since: item.lastSigned, name: name)
  }

  func pick(_ choice: VaultChoice) {
    guard choice != inForce.choice else {
      // The tap goes through while it is closing: the owner sees that it does not hold yet.
      if isClosing, !asks { send(inForce) } else { back() }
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

  /// What lets bots do less holds at once. What lets them do more is only shown until the owner allows it.
  func change(_ next: VaultWish) {
    guard let item, !isBusy else { return }
    problem = nil
    if next == inForce { return back() }
    if next.isWider(than: item) || next.choice == .always && next.places.isEmpty {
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

  private func send(_ next: VaultWish) {
    guard let item, !isBusy else { return }
    isBusy = true
    Task {
      defer { isBusy = false }
      do {
        try await desk.choose(
          next, for: item, former: former,
          reason: VaultWords.plain(VaultWords.sentence(item.kind, next, all: true, name: name)))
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

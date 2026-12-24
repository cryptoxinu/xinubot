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
  /// Looked at and not in force.
  private(set) var wish: VaultWish?
  private(set) var isBusy = false
  var problem: String?

  init(_ id: ItemId, desk: VaultDesk, name: @escaping (Slug) -> String) {
    self.id = id
    self.desk = desk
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
  var canAllow: Bool { shown.choice != .always || !shown.places.isEmpty }

  func pick(_ choice: VaultChoice) {
    guard choice != inForce.choice else { return back() }
    var next = shown
    next.choice = choice
    if choice == .always, item?.kind == .card, next.limit == nil {
      next.limit = VaultWords.firstLimit()
    }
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
    wish = nil
    problem = nil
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
          next, for: item,
          reason: VaultWords.plain(VaultWords.sentence(item.kind, next, name: name)))
        wish = nil
      } catch WorkspaceError.notSigned {
        // The owner closed the prompt. What they picked stays to be allowed.
      } catch { problem = Words.problem(error) }
    }
  }
}

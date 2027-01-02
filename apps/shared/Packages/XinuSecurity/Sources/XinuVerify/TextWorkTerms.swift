import Foundation
import XinuProtocol
import XinuSigning

/// The list, signing sheet and key all use the same destinations and verified words.
public struct TextWorkTerms: Sendable {
  public let order: TextWorkOrder
  public let destinations: [TextWorkDestination]
  public let zone: TimeZone
  public let canonical: String

  public init?(_ order: TextWorkOrder) {
    let primary = TextWorkDestination(
      account: order.account, binding: order.binding, chat: order.chat,
      participants: order.participants, group: order.group)
    let all = order.destinations ?? [primary]
    guard let first = all.first, all.count <= 100, let canonical = try? canonicalJson(order),
      let original = try? canonicalJson(primary), let listed = try? canonicalJson(first),
      original.utf8.elementsEqual(listed.utf8),
      let zone = TimeZone(identifier: order.timeZone ?? "UTC"),
      order.perRun > 0, order.perDay >= order.perRun, (order.total ?? 1) > 0,
      order.scope == .once || order.scope == .routine,
      !order.purpose.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
    else { return nil }
    // Xinu Host counts a routine under its own id and refuses one without it. A single order has none.
    switch (order.scope, order.ownId) {
    case (.once, nil): break
    case (.routine, let own?) where !own.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty:
      break
    default: return nil
    }
    for to in all {
      guard to.binding >= 0, (1...500).contains(to.participants.count),
        to.group == (to.participants.count > 1),
        Set(to.participants).count == to.participants.count,
        ([to.account, to.chat] + to.participants).allSatisfy({
          !$0.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
        })
      else { return nil }
    }
    switch (order.exactText, order.exactSha256) {
    case (nil, nil): break
    case (let text?, let digest?) where !text.isEmpty && sha256Hex(text) == digest: break
    default: return nil
    }
    self.order = order
    self.canonical = canonical
    destinations = all
    self.zone = zone
  }
}

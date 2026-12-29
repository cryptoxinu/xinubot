import Foundation
import Observation
import XinuProtocol
import XinuSigning
import XinuStore
import XinuVerify

/// Only a message that actually left this app with a proof can start an automatic text order.
/// Losing these receipts (including a restart) leaves the ordinary approval sheet.
@MainActor @Observable
public final class TextOrders {
  static let enabled = false

  private struct Receipt {
    let message: MessageId
    let run: RunId
    let thread: ThreadId
    let session: String
    let digest: String
    let at: Millis
  }

  @ObservationIgnored private var receipts: [Receipt] = []
  @ObservationIgnored private var routines: [AutomationRef] = []
  public private(set) var changes = 0
  private static let capacity = 100

  func accepted(_ item: OutboxItem, as answer: MessageAccepted, at: Millis) {
    guard let session = item.session, let thread = item.mutation.threadId else { return }
    var words: [String] = []
    for block in item.blocks {
      guard case .text(let text) = block, text.inputKind == .typed || text.inputKind == .spoken,
        text.ranges?.isEmpty != false
      else { return }
      words.append(text.text)
    }
    let purpose = words.joined(separator: "\n").trimmingCharacters(in: .whitespacesAndNewlines)
    guard !purpose.isEmpty, purpose.utf16.count <= 2048 else { return }
    receipts.append(
      Receipt(
        message: answer.messageId, run: answer.runId, thread: thread,
        session: session, digest: sha256Hex(purpose), at: at))
    if receipts.count > Self.capacity { receipts.removeFirst() }
    changes += 1
  }

  func approved(_ refs: [AutomationRef]) {
    for ref in refs {
      routines.removeAll { $0.bot == ref.bot && $0.slug == ref.slug }
      routines.append(ref)
    }
    routines = Array(routines.suffix(Self.capacity))
    changes += 1
  }

  /// Take the receipt before the first suspension. Neither another window nor a changed order
  /// with a new ID may sign for the same message a second time.
  fileprivate func take(_ order: TextWorkOrder, in session: String?) -> ThreadId? {
    guard
      let index = receipts.firstIndex(where: {
        $0.message == order.messageId && $0.session == session
      })
    else { return nil }
    let receipt = receipts[index]
    guard receipt.digest == sha256Hex(order.purpose) else { return nil }
    switch order.scope {
    case .once:
      guard receipt.run == order.workId, order.expiresAt > 0,
        order.expiresAt - receipt.at <= 86_400_000
      else { return nil }
    case .routine:
      guard
        routines.contains(
          AutomationRef(
            bot: order.bot, slug: order.workId, version: order.revision, digest: order.workDigest))
      else { return nil }
    case .unknown: return nil
    }
    receipts.remove(at: index)
    return receipt.thread
  }
}

extension Workspace {
  public func readTextOrders() async throws -> [TextWorkCard] {
    guard textOrders != nil, !isTryOut else { return [] }
    let list: TextWorkList = try await read("/text-orders")
    return list.orders.filter { $0.order.deviceId == deviceId }
  }

  private func textRoute(_ id: String, _ action: String) throws -> String {
    guard !id.isEmpty, id.utf8.count <= 128,
      id.allSatisfy({ $0.isASCII && ($0.isNumber || $0.isLetter || $0 == "_" || $0 == "-") })
    else { throw WorkspaceError.askedNoLonger }
    return "POST /text-orders/\(id)/\(action)"
  }

  /// The page only reports success when the Host has confirmed the end of the order.
  public func takeBackText(_ card: TextWorkCard) async throws {
    guard textOrders != nil, !isTryOut, card.order.deviceId == deviceId,
      card.state == .active || card.state == .ending
    else { throw WorkspaceError.askedNoLonger }
    let route = try textRoute(card.order.orderId, "revoke")
    let result = try await now(Mutation(kind: .other, route: route))
    guard case .object(let fields) = result, fields["active"] == .bool(false) else {
      throw DaemonError.unreadable
    }
  }

  /// The daemon resolves the recipients. A pending order that no longer agrees with the
  /// owner's message or the routine signed on this device stays on its usual sheet.
  public func signTextOrder(_ card: TextWorkCard, whileOpen: @MainActor () -> Bool) async throws {
    let order = card.order
    let route = try textRoute(order.orderId, "sign")
    let session = lock?.session
    func ready() -> Bool {
      !isOver && signsOrdered && whileOpen() && lock?.session == session
    }
    guard ready(), card.ordered, card.state == .pending, order.deviceId == deviceId,
      let thread = textOrders?.take(order, in: session)
    else { return }
    let talk = try await store.thread(thread, limit: 1).thread
    guard talk?.bot == order.bot, talk?.space == order.space, ready() else { return }
    let signed = try await signText(order, keepsLook: true) {
      guard ready() else { return false }
      let current = try await readTextOrders().filter { $0.order.orderId == order.orderId }
      guard current.count == 1, current.first == card else { return false }
      return try canonicalJson(current[0].order).utf8.elementsEqual(canonicalJson(order).utf8)
    }
    guard ready(), now().millis < order.expiresAt else { return }
    try await sendTextSignature(signed, to: route)
  }

  /// During the last day, renewal changes only the ID and dates. Compare bytes, including
  /// the exact spelling of every recipient, which Swift string equality can normalize.
  public func renewal(of active: TextWorkCard, among cards: [TextWorkCard]) -> TextWorkCard? {
    let old = active.order
    let time = now().millis
    let day = 86_400_000
    guard active.state == .active, old.scope == .routine, old.deviceId == deviceId,
      old.expiresAt > time, old.expiresAt - time <= day
    else { return nil }
    return cards.first { card in
      let next = card.order
      guard card.state == .pending, !card.ordered, next.orderId != old.orderId,
        next.issuedAt >= 0, next.issuedAt <= time, next.issuedAt > old.issuedAt,
        next.expiresAt > old.expiresAt, next.expiresAt - next.issuedAt <= 180 * day
      else { return false }
      var expected = old
      expected.orderId = next.orderId
      expected.issuedAt = next.issuedAt
      expected.expiresAt = next.expiresAt
      guard let bytes = try? canonicalJson(expected), let offered = try? canonicalJson(next)
      else { return false }
      return bytes.utf8.elementsEqual(offered.utf8)
    }
  }

  public func renewText(_ active: TextWorkCard, with renewal: TextWorkCard) async throws {
    let route = try textRoute(renewal.order.orderId, "sign")
    func current() async throws -> Bool {
      guard !isOver, isAttended, link.isLive, textOrders != nil else { return false }
      let list = try await readTextOrders()
      guard let old = list.first(where: { $0 == active }),
        let next = self.renewal(of: old, among: list), next == renewal
      else { return false }
      return try canonicalJson(next.order).utf8.elementsEqual(canonicalJson(renewal.order).utf8)
    }
    guard try await current() else { throw WorkspaceError.askedNoLonger }
    let signed = try await signText(renewal.order, keepsLook: false, ifStill: current)
    guard isAttended, !isOver else { throw WorkspaceError.askedNoLonger }
    try await sendTextSignature(signed, to: route)
  }

  private func sendTextSignature(_ signed: SignedTextWork, to route: String) async throws {
    let result = try await now(
      Mutation(kind: .other, route: route, body: ["signed": try json(signed)]))
    guard case .object(let fields) = result, fields["active"] == .bool(true) else {
      throw DaemonError.unreadable
    }
  }
}

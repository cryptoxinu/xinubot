import Foundation
import Observation
import XinuProtocol
import XinuSigning
import XinuStore
import XinuVerify

/// Only a message that actually left this app with a proof can start an automatic text order.
/// Losing these receipts (including a restart) leaves the order for explicit review.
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
    var tried = false
  }

  @ObservationIgnored private var receipts: [Receipt] = []
  @ObservationIgnored private var routines: [AutomationRef] = []
  public private(set) var changes = 0
  private static let capacity = 100
  public fileprivate(set) var cards: [TextWorkCard] = []
  public fileprivate(set) var couldNotRead = false
  public fileprivate(set) var busy: Set<MessageId> = []
  public fileprivate(set) var interrupted: Set<String> = []
  @ObservationIgnored fileprivate var generation = 0

  public func needsReview(_ card: TextWorkCard) -> Bool {
    card.state == .pending && !busy.contains(card.order.messageId)
      && cards.contains(where: { $0.order.orderId == card.order.orderId && $0.state == .pending })
  }

  fileprivate func beginReview(_ message: MessageId) -> Bool {
    guard busy.insert(message).inserted else { return false }
    for index in receipts.indices where receipts[index].message == message {
      receipts[index].tried = true
    }
    return true
  }

  fileprivate func finished(_ card: TextWorkCard) {
    generation += 1
    let order = card.order
    receipts.removeAll { $0.message == order.messageId }
    interrupted.remove(order.orderId)
    cards.removeAll {
      $0.order.orderId == order.orderId
        || ($0.order.messageId == order.messageId && $0.order.workId == order.workId
          && (card.renewal == true || $0.renewal == true))
    }
    changes += 1
  }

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

  /// Reserve the message across windows. An interrupted attempt requires an explicit tap.
  fileprivate func reserve(_ order: TextWorkOrder, in session: String?) -> ThreadId? {
    guard
      let index = receipts.firstIndex(where: {
        $0.message == order.messageId && $0.session == session
      })
    else { return nil }
    let receipt = receipts[index]
    guard !receipt.tried, receipt.digest == sha256Hex(order.purpose),
      !interrupted.contains(order.orderId),
      !busy.contains(order.messageId)
    else { return nil }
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
    busy.insert(order.messageId)
    receipts[index].tried = true
    return receipt.thread
  }
}

extension Workspace {
  public func readTextOrders() async throws -> [TextWorkCard] {
    guard textOrders != nil, !isTryOut else { return [] }
    let list: TextWorkList = try await read("/text-orders")
    let cards = list.orders.filter { $0.order.deviceId == deviceId }
    guard Set(cards.map(\.order.orderId)).count == cards.count else { throw DaemonError.unreadable }
    return cards
  }

  public func refreshTextOrders() async throws {
    guard let orders = textOrders else { return }
    orders.generation += 1
    let generation = orders.generation
    do {
      let latest = try await readTextOrders()
      guard generation == orders.generation else { return }
      orders.cards = latest
      orders.couldNotRead = false
      orders.interrupted.formIntersection(latest.map(\.order.orderId))
    } catch is CancellationError {
      throw CancellationError()
    } catch {
      if generation == orders.generation { orders.couldNotRead = true }
      throw error
    }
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
    textOrders?.finished(card)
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
    guard ready(), card.ordered, card.renewal != true, card.state == .pending,
      order.deviceId == deviceId,
      let orders = textOrders, let thread = orders.reserve(order, in: session)
    else { return }
    var finished = false
    defer {
      orders.busy.remove(order.messageId)
      if !finished { orders.interrupted.insert(order.orderId) }
    }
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
    finished = true
    orders.finished(card)
  }

  /// During the last day, renewal changes only the ID and dates. Compare bytes, including
  /// the exact spelling of every recipient, which Swift string equality can normalize.
  public func renewal(of active: TextWorkCard, among cards: [TextWorkCard]) -> TextWorkCard? {
    let old = active.order
    let time = now().millis
    let day = 86_400_000
    guard active.state == .active, old.scope == .routine, old.deviceId == deviceId,
      old.expiresAt > 0, old.expiresAt - time <= day
    else { return nil }
    return cards.first { card in
      let next = card.order
      guard card.state == .pending, !card.ordered, card.renewal == true,
        next.orderId != old.orderId,
        next.issuedAt >= 0, next.issuedAt <= time, next.issuedAt > old.issuedAt,
        next.expiresAt > time, next.expiresAt > old.expiresAt,
        next.expiresAt - next.issuedAt <= 180 * day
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

  /// Manual recovery, setup and renewal use the same sheet. Even after the old order
  /// expires, a pending renewal can be read and signed in full with a fresh look.
  public func finishTextOrder(_ card: TextWorkCard, ifStill shown: StillAsked = { true })
    async throws
  {
    let order = card.order
    guard let orders = textOrders, card.state == .pending, order.deviceId == deviceId,
      TextWorkTerms(order) != nil, orders.beginReview(order.messageId)
    else { throw WorkspaceError.askedNoLonger }
    var finished = false
    defer {
      orders.busy.remove(order.messageId)
      if !finished { orders.interrupted.insert(order.orderId) }
    }
    let route = try textRoute(order.orderId, "sign")
    func current() async throws -> Bool {
      guard !isOver, isAttended, link.isLive, !isTryOut else { return false }
      let list = try await readTextOrders()
      guard let next = list.first(where: { $0.order.orderId == order.orderId }),
        try canonicalJson(next).utf8.elementsEqual(canonicalJson(card).utf8)
      else { return false }
      if card.renewal == true {
        guard !card.ordered, order.scope == .routine else { return false }
        if let old = list.first(where: {
          $0.state == .active && $0.order.workId == order.workId && $0.order.bot == order.bot
            && $0.order.space == order.space
        }), renewal(of: old, among: [next]) == nil {
          return false
        }
      }
      guard try await shown() else { return false }
      return !isOver && isAttended && link.isLive && now().millis < order.expiresAt
    }
    guard try await current() else { throw WorkspaceError.askedNoLonger }
    let signed = try await signText(order, keepsLook: false, ifStill: current)
    guard isAttended, !isOver else { throw WorkspaceError.askedNoLonger }
    try await sendTextSignature(signed, to: route)
    finished = true
    orders.finished(card)
  }

  private func sendTextSignature(_ signed: SignedTextWork, to route: String) async throws {
    let result = try await now(
      Mutation(kind: .other, route: route, body: ["signed": try json(signed)]))
    guard case .object(let fields) = result, fields["active"] == .bool(true) else {
      throw DaemonError.unreadable
    }
  }
}

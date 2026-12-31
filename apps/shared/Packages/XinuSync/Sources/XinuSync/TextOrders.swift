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
  public internal(set) var signingEnabled = TextOrders.enabled
  private let device: DeviceId

  init(device: DeviceId) { self.device = device }

  /// The active order and its renewal stop together, whichever ID the owner uses.
  public enum StopState: Equatable { case sending, retry }
  fileprivate struct Work: Hashable {
    let device, bot, space, scope, id, message: String
    /// A routine that is made again under the same name is other work.
    let ownId: String?
    let revision: Int

    init(_ order: TextWorkOrder) {
      device = order.deviceId
      bot = order.bot
      space = order.space
      scope = order.scope.rawValue
      id = order.workId
      ownId = order.ownId
      message = order.messageId
      revision = order.revision
    }
  }
  /// A stop that Xinu Host has not confirmed. Its order can lose its words and leave the list while it still ends, so the
  /// ID by which the stop is asked for again is kept here. Only the answer to a stop takes it away.
  private struct Stop {
    let order: String
    var state: StopState
  }
  private var stops: [Work: Stop] = [:]

  public func stopState(_ card: TextWorkCard) -> StopState? {
    stops[Work(card.order)]?.state ?? (card.state == .ending ? .retry : nil)
  }

  /// A list update can arrive before the stop reply. Do not keep showing terms the Mac withheld.
  public var unlistedStop: StopState? {
    let missing = unlisted.values.map(\.state)
    return missing.contains(.retry) ? .retry : missing.first
  }

  private var unlisted: [Work: Stop] {
    guard !stops.isEmpty else { return [:] }
    let visible = Set(cards.map { Work($0.order) })
    return stops.filter { !visible.contains($0.key) }
  }

  fileprivate func beginStop(_ card: TextWorkCard) throws {
    let work = Work(card.order)
    let before = stops[work]
    guard before?.state != .sending else { throw WorkspaceError.askedNoLonger }
    generation += 1
    stops[work] = Stop(order: before?.order ?? card.order.orderId, state: .sending)
  }

  /// The stops to ask for again although the list no longer has their orders.
  fileprivate func beginUnlistedStops() -> [(work: Work, order: String)] {
    let again = unlisted.filter { $0.value.state == .retry }
    for work in again.keys { stops[work]?.state = .sending }
    return again.map { ($0.key, $0.value.order) }
  }

  fileprivate func failedStop(_ work: Work) { stops[work]?.state = .retry }

  fileprivate func confirmedStop(_ work: Work) {
    stops.removeValue(forKey: work)
    generation += 1
    if work.device == device { receipts.removeAll { $0.message == work.message } }
    for card in cards where Work(card.order) == work { interrupted.remove(card.order.orderId) }
    cards.removeAll { Work($0.order) == work }
    changes += 1
  }

  fileprivate func received(_ latest: [TextWorkCard]) {
    for card in latest where card.state == .ending {
      let work = Work(card.order)
      if stops[work] == nil { stops[work] = Stop(order: card.order.orderId, state: .retry) }
    }
    cards = latest
    couldNotRead = false
    interrupted.formIntersection(latest.map(\.order.orderId))
  }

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

  public func canSign(_ card: TextWorkCard) -> Bool {
    signingEnabled && card.order.deviceId == device && card.state == .pending
      && stopState(card) == nil
  }

  public func needsReview(_ card: TextWorkCard) -> Bool {
    canSign(card) && !busy.contains(card.order.messageId)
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
    let work = Work(card.order)
    guard stops[work] == nil else { return }
    generation += 1
    let order = card.order
    if order.deviceId == device { receipts.removeAll { $0.message == order.messageId } }
    interrupted.remove(order.orderId)
    cards.removeAll {
      $0.order.orderId == order.orderId
        || (Work($0.order) == work && (card.renewal == true || $0.renewal == true))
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
    guard !isTryOut, await has("GET /text-orders") else { return [] }
    let list: TextWorkList
    do {
      list = try await read("/text-orders")
    } catch DaemonError.refused(let body) where [.unsupported, .notFound].contains(body.code) {
      // A Mac from before text orders has no list.
      return []
    }
    let cards = list.orders
    guard Set(cards.map(\.order.orderId)).count == cards.count else { throw DaemonError.unreadable }
    return cards
  }

  public func refreshTextOrders() async throws {
    let orders = textOrders
    orders.generation += 1
    let generation = orders.generation
    do {
      let latest = try await readTextOrders()
      guard generation == orders.generation else { return }
      orders.received(latest)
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
    guard !isTryOut, card.state == .active || card.state == .pending || card.state == .ending
    else { throw WorkspaceError.askedNoLonger }
    let route = try textRoute(card.order.orderId, "revoke")
    let work = TextOrders.Work(card.order)
    try textOrders.beginStop(card)
    do {
      try await stopText(route)
      textOrders.confirmedStop(work)
    } catch {
      textOrders.failedStop(work)
      throw error
    }
  }

  /// Reads the list, then asks again for every unconfirmed stop whose order is no longer in it. What fails stays
  /// `unlistedStop`, where the page tells it and offers this again.
  public func checkTextOrders() async throws {
    try await refreshTextOrders()
    guard !isTryOut else { return }
    for (work, order) in textOrders.beginUnlistedStops() {
      do {
        try await stopText(textRoute(order, "revoke"))
        textOrders.confirmedStop(work)
      } catch {
        textOrders.failedStop(work)
      }
    }
  }

  private func stopText(_ route: String) async throws {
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
      !isOver && signsOrdered && whileOpen() && lock?.session == session && textOrders.canSign(card)
    }
    guard ready(), card.ordered, card.renewal != true,
      let orders = textSigning, let thread = orders.reserve(order, in: session)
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
    guard let orders = textSigning, orders.stopState(active) == nil,
      active.state == .active, old.scope == .routine, old.deviceId == deviceId,
      old.expiresAt > 0, old.expiresAt - time <= day
    else { return nil }
    return cards.first { card in
      let next = card.order
      guard orders.canSign(card), !card.ordered, card.renewal == true,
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
    guard let orders = textSigning, orders.canSign(card),
      TextWorkTerms(order) != nil, orders.beginReview(order.messageId)
    else { throw WorkspaceError.askedNoLonger }
    var finished = false
    defer {
      orders.busy.remove(order.messageId)
      if !finished { orders.interrupted.insert(order.orderId) }
    }
    let route = try textRoute(order.orderId, "sign")
    func current() async throws -> Bool {
      guard !isOver, isAttended, link.isLive, orders.canSign(card) else { return false }
      let list = try await readTextOrders()
      guard let next = list.first(where: { $0.order.orderId == order.orderId }),
        try canonicalJson(next).utf8.elementsEqual(canonicalJson(card).utf8)
      else { return false }
      if card.renewal == true {
        guard !card.ordered, order.scope == .routine else { return false }
        if let old = list.first(where: {
          $0.state == .active && $0.order.deviceId == deviceId
            && $0.order.workId == order.workId && $0.order.bot == order.bot
            && $0.order.space == order.space && $0.order.ownId == order.ownId
        }), renewal(of: old, among: [next]) == nil {
          return false
        }
      }
      guard try await shown() else { return false }
      return !isOver && isAttended && link.isLive && orders.canSign(card)
        && now().millis < order.expiresAt
    }
    guard try await current() else { throw WorkspaceError.askedNoLonger }
    let signed = try await signText(order, keepsLook: false, ifStill: current)
    guard isAttended, !isOver, orders.canSign(card) else { throw WorkspaceError.askedNoLonger }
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

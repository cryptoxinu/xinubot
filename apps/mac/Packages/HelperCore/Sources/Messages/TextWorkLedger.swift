import Foundation
import XinuProtocol
import XinuSigning

/// Host remembers the signed bytes by digest, never the purpose, words or recipient list.
/// Quotas survive reinstalling a signature, renewing it and restarting Host. A new revision begins its own.
struct TextWorkLedger: Codable, Sendable, Equatable {
  private struct Entry: Codable, Sendable, Equatable {
    var revision: Int
    var terms: String
    var body: String
    var previousBody: String?
    var id: String
    var issuedAt: Millis
    var expiresAt: Millis
    var day = -1
    var today = 0
    var lastUse: Millis?
    var delivered: Set<String>?
    var runs: [String: Int] = [:]
    var actions: Set<String> = []
  }

  private var entries: [String: Entry] = [:]
  private var ended: [String: Millis] = [:]
  private var brake = 0
  private static let longest = 180 * TextDesk.kept
  private static let blocked = HelperFailure(.policyBlocked, "this order no longer permits a text")
  private static let mismatch = HelperFailure(
    .approvalMismatch, "the text does not match the order")

  static func end(_ p: EndTextWork, in state: StateBox, now: Millis) throws {
    try state.change { s in
      var book = s.textWork ?? Self()
      if p.all && p.orderId == nil {
        book.brake = max(book.brake, now)
      } else if !p.all, let id = p.orderId, !id.isEmpty {
        // This can reach Host before the install it cancels.
        book.ended[sha256Hex(id)] = now
      } else {
        throw HelperFailure(.invalidArgument, "name one order or stop all")
      }
      s.textWork = book
    }
  }

  private static func digest(_ value: String) -> Bool {
    value.utf8.count == 64
      && value.utf8.allSatisfy { (48...57).contains($0) || (97...102).contains($0) }
  }

  private static func checked(_ signed: SignedTextWork, state: HelperState, store: TextStore) throws
    -> TextWorkOrder
  {
    guard state.switches.contains("apple.messages"), state.switches.contains(Switches.texting)
    else {
      throw switchedOff(Switches.texting)
    }
    let key = try AuthorityVerifier.key(signed.keyId, state)
    guard verifySignature(signed.body, signed.signature, key.pub),
      let o = try? JSONDecoder().decode(TextWorkOrder.self, from: Data(signed.body.utf8)),
      try canonicalJson(o).utf8.elementsEqual(signed.body.utf8),
      o.deviceId == key.deviceId, o.epoch == state.epoch
    else { throw HelperFailure(.badSignature, "the signed text order does not check") }
    let now = store.clock.millis()
    guard o.issuedAt > 0, o.issuedAt <= now, now < o.expiresAt,
      o.expiresAt - o.issuedAt <= (o.scope == .once ? TextDesk.kept : longest)
    else { throw HelperFailure(.approvalExpired, "the text order is outside its time") }
    guard o.scope == .once || o.scope == .routine, o.revision > 0, o.binding >= 0, o.perRun > 0,
      o.perRun <= o.perDay,
      o.scope != .once
        || (o.perDay == o.perRun && (o.total ?? o.perRun) == o.perRun
          && o.revision == 1 && o.workDigest == sha256Hex(o.purpose)),
      ownIdFits(o),
      digest(o.workDigest), o.exactSha256.map(digest) ?? true,
      ![o.orderId, o.workId, o.messageId, o.bot, o.space, o.account, o.chat, o.purpose].contains(
        ""),
      !o.participants.isEmpty, o.participants.allSatisfy({ !$0.isEmpty && normalHandle($0) == $0 }),
      Set(o.participants).count == o.participants.count
    else { throw mismatch }
    let places = destinations(o)
    guard places.first == primary(o), places.count == o.perRun, places.count <= 100,
      Set(places.map(\.chat)).count == places.count,
      let zone = o.timeZone, TimeZone(identifier: zone) != nil,
      o.total.map({ $0 > 0 }) ?? true, o.exactText.map({ sha256Hex($0) }) == o.exactSha256
    else { throw mismatch }
    let line = try store.open()
    for place in places {
      guard place.account == o.account, place.binding == o.binding,
        !place.participants.isEmpty,
        place.participants.allSatisfy({ !$0.isEmpty && normalHandle($0) == $0 }),
        Set(place.participants).count == place.participants.count,
        let chat = try store.chat(line, id: place.chat), chat.isGroup == place.group,
        Set(chat.members) == Set(place.participants)
      else { throw mismatch }
      if place.group {
        guard place.participants.count > 1, chat.name?.isEmpty == false,
          try store.ownerWrote(line, in: chat)
        else { throw mismatch }
      } else if place.participants.count != 1 {
        throw mismatch
      }
    }
    return o
  }

  /// A routine names its own id, and a single order has none.
  private static func ownIdFits(_ o: TextWorkOrder) -> Bool {
    guard let id = o.ownId else { return o.scope == .once }
    return o.scope == .routine && !id.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
  }

  private static func primary(_ o: TextWorkOrder) -> TextWorkDestination {
    .init(
      account: o.account, binding: o.binding, chat: o.chat, participants: o.participants,
      group: o.group)
  }

  private static func destinations(_ o: TextWorkOrder) -> [TextWorkDestination] {
    o.destinations ?? [primary(o)]
  }

  /// A routine is counted under its own id: one that is made later under the same name is another one.
  private static func work(_ o: TextWorkOrder) throws -> String {
    let id = o.scope == .routine ? o.ownId ?? "" : o.workId
    return sha256Hex(try canonicalJson([o.scope.rawValue, o.bot, o.space, id]))
  }

  static func install(_ signed: SignedTextWork, in state: StateBox, store: TextStore) throws {
    try state.change { s in
      let o = try checked(signed, state: s, store: store)
      var book = s.textWork ?? Self()
      let id = sha256Hex(o.orderId)
      guard o.issuedAt > book.brake, book.ended[id] == nil else { throw blocked }
      let key = try work(o)
      let hash = sha256Hex(signed.body)
      var terms = o
      terms.orderId = ""
      terms.issuedAt = 0
      terms.expiresAt = 0
      var next = Entry(
        revision: o.revision, terms: sha256Hex(try canonicalJson(terms)), body: hash,
        id: id, issuedAt: o.issuedAt, expiresAt: o.expiresAt)
      if let prior = book.entries[key] {
        if prior.body == hash { return }
        guard o.scope == .routine, o.issuedAt >= prior.issuedAt, prior.id != id,
          o.revision > prior.revision
            || (o.revision == prior.revision && prior.terms == next.terms
              && o.expiresAt > prior.expiresAt && book.ended[prior.id] == nil
              && prior.issuedAt > book.brake)
        else { throw blocked }
        // A new revision is a new order with limits of its own. Only the clock goes on.
        next.lastUse = prior.lastUse
        if o.revision == prior.revision {
          // The install reply can be lost. Until the daemon uses the renewal, its old
          // signature can still spend from this very same entry after the live check.
          next.previousBody = prior.body
          next.delivered = prior.delivered
          next.day = prior.day
          next.today = prior.today
          next.runs = prior.runs
          next.actions = prior.actions
        }
      }
      let now = store.clock.millis()
      book.ended = book.ended.filter { $0.value >= now - longest }
      book.entries[key] = next
      s.textWork = book
    }
  }

  static func consume(_ p: OrderedTextParams, payload: Data, in state: StateBox, store: TextStore)
    throws
  {
    try state.change { s in
      let o = try checked(p.signed, state: s, store: store)
      let key = try work(o)
      let body = sha256Hex(p.signed.body)
      guard var book = s.textWork, let entry = book.entries[key],
        entry.body == body || entry.previousBody == body,
        book.ended[entry.id] == nil, book.ended[sha256Hex(o.orderId)] == nil,
        o.issuedAt > book.brake
      else { throw blocked }
      let c = p.content
      let hash = sha256Hex(payload)
      guard !p.actionId.isEmpty, !p.runId.isEmpty, c.bot == o.bot, c.space == o.space,
        c.tool == "draft_message", c.operation == "send", c.machine == "host",
        c.binding == o.binding,
        c.payloadSha256 == hash, o.exactSha256 == nil || o.exactSha256 == hash,
        case .text(let target) = try fromJSON(SendTarget.self, .object(c.target)),
        target.account == o.account,
        let place = destinations(o).first(where: { $0.chat == target.chat }),
        target.participants.count == place.participants.count,
        Set(target.participants) == Set(place.participants),
        let zone = o.timeZone.flatMap({ TimeZone(identifier: $0) })
      else { throw mismatch }
      let now = store.clock.millis()
      let run = sha256Hex(p.runId)
      let action = sha256Hex(p.actionId)
      guard s.textsSent?[p.actionId] == nil, !entry.actions.contains(action) else {
        throw HelperFailure(.conflict, "this text was handed to Messages before")
      }
      var calendar = Calendar(identifier: .gregorian)
      calendar.timeZone = zone
      let date = Date(timeIntervalSince1970: Double(now) / 1000)
      let day = Int(calendar.startOfDay(for: date).timeIntervalSince1970)
      let delivery = sha256Hex(try canonicalJson([p.runId, target.chat]))
      let today = day > entry.day ? 0 : entry.today
      guard now >= (entry.lastUse ?? 0), entry.delivered?.contains(delivery) != true,
        entry.actions.count < (o.total ?? Int.max), day >= entry.day, today < o.perDay,
        entry.runs[run, default: 0] < o.perRun,
        o.scope != .once || p.runId == o.workId
      else { throw blocked }
      var next = entry
      if entry.body == body { next.previousBody = nil }
      next.lastUse = now
      var delivered = entry.delivered ?? []
      delivered.insert(delivery)
      next.delivered = delivered
      next.day = day
      next.today = today + 1
      next.runs[run, default: 0] += 1
      next.actions.insert(action)
      book.entries[key] = next
      s.textWork = book
      var sent = s.textsSent ?? [:]
      sent[p.actionId] = .init(at: now)
      s.textsSent = sent
    }
  }
}

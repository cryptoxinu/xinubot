import Foundation
import XinuProtocol
import XinuSigning

/// The namespace `apple.messages`: the texts of this Mac, read as they lie there, and one text at a time that the owner has
/// signed (L23).
public final class TextDesk: NamespaceHandling {
  private let state: StateBox
  private let store: TextStore
  private let proof: TextProof
  private let mac: any MacFacts
  private let verifier: AuthorityVerifier
  /// The vault, for a text with a kept secret in it. Without it no such text goes.
  private let vault: VaultSealer?

  /// So long it is kept that a text was seen to leave, and so long one is looked for that was not.
  static let kept = 24 * 60 * 60 * 1000
  static let sought = 8 * kept
  /// An error in the store can still go away in this time, when Messages tries another way.
  static let settles = 60_000

  private let workEnabled: Bool
  public init(
    state: StateBox, store: TextStore, proof: TextProof, mac: any MacFacts,
    vault: VaultSealer? = nil, workEnabled: Bool = false
  ) {
    self.workEnabled = workEnabled
    (self.state, self.store, self.proof, self.mac, self.vault) = (state, store, proof, mac, vault)
    verifier = AuthorityVerifier(state: state)
  }

  public func handle(_ method: HelperMethod, _ params: JSONValue) async throws -> JSONValue {
    forgetOld()
    switch method {
    case .appleMessagesSearch:
      return try jsonValue(store.search(fromJSON(TextSearchParams.self, params)))
    case .appleMessagesHistory:
      return try jsonValue(store.history(fromJSON(TextHistoryParams.self, params)))
    case .appleMessagesNewSince:
      return try jsonValue(store.newSince(fromJSON(TextNewParams.self, params)))
    case .appleMessagesChats:
      return try jsonValue(store.chats(fromJSON(TextChatsParams.self, params)))
    case .appleMessagesState:
      return try jsonValue(TextState(reading: reading(), sending: sending()))
    case .appleMessagesSent:
      return try jsonValue(became(fromJSON(TextSentParams.self, params)))
    case .appleMessagesEndOrder:
      try TextWorkLedger.end(
        fromJSON(EndTextWork.self, params), in: state, now: store.clock.millis())
      return .object([:])
    case .appleMessagesOrder, .appleMessagesSendOrdered:
      guard workEnabled else { throw HelperFailure(.unsupported, "text orders are off") }
      if method == .appleMessagesOrder {
        try TextWorkLedger.install(fromJSON(SignedTextWork.self, params), in: state, store: store)
        return .object([:])
      }
      throw HelperFailure(.policyBlocked, "the order cannot be checked")
    case .appleMessagesSend: return try jsonValue(await send(fromJSON(SignedParams.self, params)))
    case .appleMessagesGive: return try jsonValue(await give(fromJSON(TextGiveParams.self, params)))
    default: throw HelperFailure(.unsupported, "\(method.rawValue) is not in this build")
    }
  }

  private func reading() -> TextState.Reading {
    do {
      _ = try store.open()
      return .ok
    } catch {
      return switch error as? HelperFailure {
      case TextStore.noStore: .noStore
      case TextStore.unknownLayout: .unknownLayout
      default: .permissionMissing
      }
    }
  }
  private func sending() -> TextState.Sending {
    if !proof.isSwitchedOn { return .switchedOff }
    if !proof.isGood { return .notProven }
    if mac.session().locked { return .hostLocked }
    return reading() == .ok ? .ok : .cannotRead
  }

  // MARK: Sending

  /// What is refused before the text is handed over says so: nothing has left. After that there is a receipt, or an error
  /// that says that nobody knows (rules 12 to 16 of L23).
  private func send(_ p: SignedParams) async throws -> Receipt {
    guard let payload = Data(base64Encoded: p.payload) else {
      throw HelperFailure(.invalidArgument, "the payload is not base64")
    }
    let request = AuthorityRequest(content: p.content, payload: payload, authority: p.authority)
    let (proof, store) = (proof, store)
    return try await proof.sending.inTurn { [self] in
      // Checked when it is its turn, so that nothing that waited goes by an old look.
      let (text, chat, action, row) = try beforeItLeaves { () -> (String, String, String, Int) in
        let action = try Self.action(p.authority)
        // First, since an approval that ended meanwhile says nothing of a text that went with it.
        try isNew(action, state.now)
        let verified = try verifier.verify(request, for: Self.operation, now: store.clock.now())
        let (text, chat) = try ready(p.content, payload)
        let row = try store.newestRow()
        try verifier.commitUse(verified)
        try record(action)
        return (text, chat, action, row)
      }
      return try await handOver(text, action, chat, after: row)
    }
  }

  /// Ask again inside the send queue. A missed end or a broken channel stops this order alone.
  func sendOrdered(
    _ params: JSONValue, check: @escaping @Sendable (TextWorkCheck) async throws -> Bool
  ) async throws -> JSONValue {
    guard workEnabled else { throw HelperFailure(.unsupported, "text orders are off") }
    let p = try fromJSON(OrderedTextParams.self, params)
    let receipt = try await proof.sending.inTurn { [self] in
      guard
        let order = try? JSONDecoder().decode(TextWorkOrder.self, from: Data(p.signed.body.utf8))
      else {
        throw HelperFailure(.badSignature, "the signed order cannot be read")
      }
      let question = TextWorkCheck(
        orderId: order.orderId, bodySha256: sha256Hex(p.signed.body), runId: p.runId,
        actionId: p.actionId)
      guard (try? await check(question)) == true else {
        throw HelperFailure(.policyBlocked, "the order is no longer active or cannot be checked")
      }
      let (text, chat, row) = try beforeItLeaves { () -> (String, String, Int) in
        try isNew(p.actionId, state.now)
        guard let payload = Data(base64Encoded: p.payload) else {
          throw HelperFailure(.invalidArgument, "the payload is not base64")
        }
        let (text, chat) = try ready(p.content, payload)
        let row = try store.newestRow()
        try TextWorkLedger.consume(p, payload: payload, in: state, store: store)
        return (text, chat, row)
      }
      return try await handOver(p.actionId, text, chat, row)
    }
    return try jsonValue(receipt)
  }

  private func handOver(_ action: String, _ text: String, _ chat: String, _ row: Int) async throws
    -> Receipt
  {
    let left: TextLeft
    do { left = try await proof.sending.one(text, chat: chat, after: row) } catch {
      // macOS lets Xinu Host tell Messages nothing any more, so the button to turn it on is there again.
      if error as? HelperFailure == TextSending.notAllowed {
        try? state.change { $0.textsProvenOn = nil }
      }
      throw error
    }
    let at = store.clock.millis()
    // Messages has the text, whether or not this can be written down.
    note(action, left.id, sentAt: left.isSent ? at : nil)
    return Self.receipt(left, chat: chat, at: at)
  }
  /// `unseen`: Messages took it, and nobody saw it leave. It is no proof that it was sent.
  private static func receipt(_ left: TextLeft, chat: String, at: Millis) -> Receipt {
    var ref: JSONObject = ["chat": .string(chat)]
    if let id = left.id { ref["messageId"] = .string(id) }
    if let service = left.service { ref["service"] = .string(service) }
    if !left.isSent { ref["unseen"] = .bool(true) }
    return Receipt(level: left.isSent ? .readBack : .submitted, ref: ref, at: at)
  }
  /// Whatever stops it here, the text is still here. Only one that was handed over before does not say so.
  private func beforeItLeaves<T>(_ work: () throws -> T) throws -> T {
    do { return try work() } catch {
      let failure =
        error as? HelperFailure ?? HelperFailure(.toolFailed, "the text could not be prepared")
      if failure.code == .conflict { throw failure }
      throw HelperFailure(
        failure.code, failure.message,
        details: (failure.details ?? [:]).merging(["left": .bool(false)]) { $1 },
        endsChannel: failure.endsChannel)
    }
  }
  private func isNew(_ action: String, _ state: HelperState) throws {
    guard state.textsSent?[action] == nil else {
      throw HelperFailure(.conflict, "this text was handed to Messages before")
    }
  }
  private func record(_ action: String) throws {
    // Written before the text leaves. One action is one text, whoever asks a second time and with what approval.
    try state.change {
      try isNew(action, $0)
      var all = $0.textsSent ?? [:]
      all[action] = .init(at: store.clock.millis())
      $0.textsSent = all
    }
  }
  private func handOver(_ text: String, _ action: String, _ chat: String, after row: Int)
    async throws -> Receipt
  {
    let left: TextLeft
    do { left = try await proof.sending.one(text, chat: chat, after: row) } catch {
      // macOS lets Xinu Host tell Messages nothing any more, so the button to turn it on is there again.
      if error as? HelperFailure == TextSending.notAllowed {
        try? state.change { $0.textsProvenOn = nil }
      }
      throw error
    }
    let at = store.clock.millis()
    // Messages has the text, whether or not this can be written down.
    note(action, left.id, sentAt: left.isSent ? at : nil)
    return Self.receipt(left, chat: chat, at: at)
  }

  /// A text with one value of the vault in it (L82b). The value goes from the vault into the text here, and to nobody
  /// else. Whether it may leave is judged by the vault, as for every other place.
  private func give(_ p: TextGiveParams) async throws -> Receipt {
    let use = try fromJSON(VaultUseTarget.self, .object(p.use.content.target))
    guard let vault, case .person(let person) = use.place, use.fields.count == 1 else {
      throw HelperFailure(.unsupported, "this does not go into a text")
    }
    let (before, after) = try Self.words(p)
    if let authority = p.use.authority {
      guard try Self.action(authority) == p.id else {
        throw HelperFailure(.approvalMismatch, "the approval is for another action")
      }
    }
    let (proof, store) = (proof, store)
    return try await proof.sending.inTurn { [self] in
      try mayGo()
      guard let chat = try store.chat(store.open(), id: p.chat) else { throw TextStore.noChat }
      guard !chat.isGroup, chat.members == [normalHandle(person.handle)] else {
        throw HelperFailure(.approvalMismatch, "this chat is not with the person who was approved")
      }
      let row = try store.newestRow()
      try isNew(p.id, state.now)
      let value = try vault.release(p.use).fields.first?.value ?? ""
      let text = before + value + after
      guard !value.isEmpty, text.count <= TextStore.mostChars else {
        throw HelperFailure(.invalidArgument, "this value does not fit into a text")
      }
      try record(p.id)
      return try await handOver(text, p.id, chat.id, after: row)
    }
  }
  /// The signed words on both sides of the place for the value. What stands above the first empty line is for the owner.
  private static func words(_ p: TextGiveParams) throws -> (before: String, after: String) {
    guard let payload = Data(base64Encoded: p.use.payload),
      sha256Hex(payload) == p.use.content.payloadSha256,
      let all = String(validating: payload, as: UTF8.self), let head = all.range(of: "\n\n"),
      p.standIn.hasPrefix("[vault: "), p.standIn.hasSuffix("]"), !p.standIn.contains("\n")
    else { throw HelperFailure(.invalidArgument, "this is no text with a place for a value") }
    let parts = String(all[head.upperBound...]).components(separatedBy: p.standIn)
    guard parts.count == 2 else {
      throw HelperFailure(.invalidArgument, "the value has no one place in this text")
    }
    return (parts[0], parts[1])
  }
  private static let operation = ExpectedOperation(
    namespace: "apple.messages", tool: "draft_message", operation: "send", acceptsGrant: false,
    subject: { _, _ in nil })

  private func mayGo() throws {
    switch sending() {
    case .ok: break
    case .hostLocked: throw HelperFailure(.hostLocked, "the Mac is locked")
    case .switchedOff: throw switchedOff(Switches.texting)
    case .cannotRead: throw TextStore.noRight
    case .notProven, .unknown:
      throw HelperFailure(
        .unsupported, "no test text was seen to leave under this version of macOS",
        details: ["reason": .string("not_proven")])
    }
  }
  /// The text and its chat, when this Mac can send now and the chat still has the people who were approved.
  private func ready(_ content: ActionContent, _ payload: Data) throws -> (
    text: String, chat: String
  ) {
    try mayGo()
    guard case .text(let target) = try fromJSON(SendTarget.self, .object(content.target)),
      let text = String(validating: payload, as: UTF8.self),
      !TextStore.compared(text).isEmpty, text.count <= TextStore.mostChars
    else { throw HelperFailure(.invalidArgument, "this is no text") }
    guard target.attachments.isEmpty else {
      throw HelperFailure(.unsupported, "a text goes without a file")
    }
    guard let chat = try store.chat(store.open(), id: target.chat) else { throw TextStore.noChat }
    guard Set(target.participants.map(normalHandle)) == Set(chat.members),
      membersDigest(chat.members) == target.membersDigest
    else {
      throw HelperFailure(.approvalMismatch, "other people are in this chat than were approved")
    }
    return (text, chat.id)
  }
  private static func action(_ a: SignedAuthority) throws -> String {
    guard case .approval(let body)? = try? parseSignedBody(a.body, expected: [.approval]) else {
      throw HelperFailure(.approvalMismatch, "the approval names no action")
    }
    return body.actionId
  }

  // MARK: What became of it

  /// Looks at the row of this very text again. A text can leave long after it was handed over, or be given up.
  private func became(_ p: TextSentParams) throws -> TextSent {
    // Without the recorded id, even a single matching text could be the owner's own.
    guard let one = state.now.textsSent?[p.actionId], let id = one.id else {
      return TextSent(state: .notFound)
    }
    if let at = one.sentAt {
      let left = TextLeft(id: id, isSent: true)
      return TextSent(state: .sent, receipt: Self.receipt(left, chat: p.chat, at: at))
    }
    guard let row = try store.outgoing(id: id) else { return TextSent(state: .notFound) }
    let now = store.clock.millis()
    note(p.actionId, row.id, sentAt: row.hasLeft ? now : nil)
    if row.hasLeft {
      let left = TextLeft(id: row.id, service: row.service.rawValue, isSent: true)
      return TextSent(state: .sent, receipt: Self.receipt(left, chat: p.chat, at: now))
    }
    guard row.hasError else { return TextSent(state: .waiting) }
    // Sent and in error at once: nobody knows.
    if row.isSent { return TextSent(state: .notFound) }
    return TextSent(state: now - one.at > Self.settles ? .notDelivered : .waiting)
  }
  private func note(_ action: String, _ id: String?, sentAt: Millis?) {
    guard let id, let one = state.now.textsSent?[action], one.id != id || sentAt != nil else {
      return
    }
    try? state.change {
      $0.textsSent?[action]?.id = id
      guard let sentAt else { return }
      $0.textsSent?[action]?.sentAt = sentAt
    }
  }
  /// With each call, so that nothing stays for want of a next text.
  private func forgetOld() {
    let now = store.clock.millis()
    let isOld = { (one: HelperState.SentText) in
      now - one.at >= (one.sentAt == nil ? Self.sought : Self.kept)
    }
    guard state.now.textsSent?.values.contains(where: isOld) == true else { return }
    try? state.change { $0.textsSent = $0.textsSent?.filter { !isOld($0.value) } }
  }
}

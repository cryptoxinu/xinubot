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

  /// So long it is kept what became of a text. Its words are not.
  static let kept = 24 * 60 * 60 * 1000
  /// To one chat (contracts, section 11). A count of our own, in case the daemon has lost its own.
  static let mostAnHour = 5
  static let mostADay = 30
  private static let hour = 60 * 60 * 1000

  public init(
    state: StateBox, store: TextStore, proof: TextProof, mac: any MacFacts,
    vault: VaultSealer? = nil
  ) {
    (self.state, self.store, self.proof, self.mac, self.vault) = (state, store, proof, mac, vault)
    verifier = AuthorityVerifier(state: state)
  }

  public func handle(_ method: HelperMethod, _ params: JSONValue) async throws -> JSONValue {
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
      let id = try fromJSON(TextSentParams.self, params).actionId
      return try jsonValue(TextSent(receipt: state.now.textsSent?[id]?.receipt))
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

  /// What is refused before the text is handed over has a code that says so: nothing has left. After that there is a receipt,
  /// or an error that says that nobody knows (rules 12 to 16 of L23).
  private func send(_ p: SignedParams) async throws -> Receipt {
    guard let payload = Data(base64Encoded: p.payload) else {
      throw HelperFailure(.invalidArgument, "the payload is not base64")
    }
    let request = AuthorityRequest(content: p.content, payload: payload, authority: p.authority)
    let (proof, store) = (proof, store)
    return try await proof.sending.inTurn { [self] in
      // Checked when it is its turn, so that nothing that waited goes by an old look.
      let verified = try verifier.verify(request, for: Self.operation, now: store.clock.now())
      let (text, chat) = try ready(p.content, payload)
      let action = try Self.action(p.authority)
      let row = try store.newestRow()
      _ = try noted(action, chat, state.now)
      try verifier.commitUse(verified)
      return try await handOver(text, action, chat, after: row)
    }
  }
  private func handOver(_ text: String, _ action: String, _ chat: String, after row: Int)
    async throws -> Receipt
  {
    // Written before the text leaves. One action is one text, whoever asks a second time and with what approval.
    try state.change { $0.textsSent = try noted(action, chat, $0) }
    let left: TextLeft
    do { left = try await proof.sending.one(text, chat: chat, after: row) } catch {
      // macOS lets Xinu Host tell Messages nothing any more, so the button to turn it on is there again.
      if error as? HelperFailure == TextSending.notAllowed {
        try? state.change { $0.textsProvenOn = nil }
      }
      throw error
    }
    let at = store.clock.millis()
    var ref: JSONObject = ["chat": .string(chat)]
    if let id = left.id { ref["messageId"] = .string(id) }
    if let service = left.service { ref["service"] = .string(service) }
    let receipt = Receipt(level: left.row == nil ? .submitted : .readBack, ref: ref, at: at)
    // The text has left, whether or not this can be written down.
    if left.row != nil { try? state.change { $0.textsSent?[action]?.receipt = receipt } }
    return receipt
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
      _ = try noted(p.id, chat.id, state.now)
      let value = try vault.release(p.use).fields.first?.value ?? ""
      let text = before + value + after
      guard !value.isEmpty, text.count <= TextStore.mostChars else {
        throw HelperFailure(.invalidArgument, "this value does not fit into a text")
      }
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

  /// What was sent within a day, with this one. It refuses a text that was handed over before, and one too many.
  private func noted(_ action: String, _ chat: String, _ state: HelperState) throws
    -> [String: HelperState.SentText]
  {
    let now = store.clock.millis()
    let place = sha256Hex(chat)
    var all = (state.textsSent ?? [:]).filter { now - $0.value.at < Self.kept }
    guard all[action] == nil else {
      throw HelperFailure(.conflict, "this text was handed to Messages before")
    }
    let there = all.values.filter { $0.chat == place }
    guard there.count < Self.mostADay,
      there.count(where: { now - $0.at < Self.hour }) < Self.mostAnHour
    else {
      throw HelperFailure(
        .policyBlocked, "too many texts to one chat", details: ["limit": .string("texts")])
    }
    all[action] = .init(at: now, chat: place)
    return all
  }
}

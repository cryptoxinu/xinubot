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

  /// So long it is kept that a text was seen to leave, and so long one is looked for that was not.
  static let kept = 24 * 60 * 60 * 1000
  static let sought = 8 * kept
  /// An error in the store can still go away in this time, when Messages tries another way.
  static let settles = 60_000
  /// Between the hand-over and the date of its row.
  static let near = 120_000

  public init(state: StateBox, store: TextStore, proof: TextProof, mac: any MacFacts) {
    (self.state, self.store, self.proof, self.mac) = (state, store, proof, mac)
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
    case .appleMessagesSend: return try jsonValue(await send(fromJSON(SignedParams.self, params)))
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
        // Written before the text leaves. One action is one text, whoever asks a second time and with what approval.
        try state.change {
          try isNew(action, $0)
          var all = $0.textsSent ?? [:]
          all[action] = .init(
            at: store.clock.millis(), after: row, words: TextStore.digest(text))
          $0.textsSent = all
        }
        return (text, chat, action, row)
      }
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
  private static let operation = ExpectedOperation(
    namespace: "apple.messages", tool: "draft_message", operation: "send", acceptsGrant: false,
    subject: { _, _ in nil })

  /// The text and its chat, when this Mac can send now and the chat still has the people who were approved.
  private func ready(_ content: ActionContent, _ payload: Data) throws -> (
    text: String, chat: String
  ) {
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
    guard let one = state.now.textsSent?[p.actionId] else { return TextSent(state: .notFound) }
    if let at = one.sentAt {
      let left = TextLeft(id: one.id, isSent: true)
      return TextSent(state: .sent, receipt: Self.receipt(left, chat: p.chat, at: at))
    }
    guard let row = try row(of: one, in: p.chat) else { return TextSent(state: .notFound) }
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
  /// By its name in Messages, and else by its words, when only one can be meant: the owner may have written the same.
  private func row(of one: HelperState.SentText, in chat: String) throws -> TextStore.Outgoing? {
    if let id = one.id { return try store.outgoing(id: id) }
    guard let after = one.after, let words = one.words else { return nil }
    let all: [TextStore.Outgoing]
    do { all = try store.outgoing(after: after, chat: chat, words: words) } catch {
      if error as? HelperFailure == TextStore.noChat { return nil }
      throw error
    }
    let near = all.filter { abs($0.at - one.at) <= Self.near }
    return near.count == 1 ? near[0] : nil
  }
  private func note(_ action: String, _ id: String?, sentAt: Millis?) {
    guard let id, let one = state.now.textsSent?[action], one.id != id || sentAt != nil else {
      return
    }
    try? state.change {
      $0.textsSent?[action]?.id = id
      guard let sentAt else { return }
      $0.textsSent?[action]?.sentAt = sentAt
      // Nothing has to be found any more.
      $0.textsSent?[action]?.words = nil
      $0.textsSent?[action]?.after = nil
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

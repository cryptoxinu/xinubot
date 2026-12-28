import Foundation
import XinuCompat
import XinuPlatform
import XinuProtocol
import XinuStore
import XinuSync

extension DraftCard {
  /// Without the question itself, the owner confirms the exact address before opening X.
  public var xDestinationToReview: String? {
    guard case .x(let post) = target, x?.answers == nil else { return nil }
    return post.replyTo?.postId
  }
}

/// What the owner sends themself, from the Messages of this device or on X's own page (R-108, R-130). The Mac gives it out
/// first, and only what came back is shown there: neither a second device nor the bot can send it meanwhile. Nothing here
/// says that it went. The owner does, or the Mac finds it in Messages.
extension Stage {
  enum ByHandPlace: Sendable { case messages, x }

  func open(_ card: CardRecord, rev: Int, in place: ByHandPlace) async throws {
    var tap: JSONObject = ["action": .string("handoff"), "rev": .integer(Int64(rev))]
    if case .x = place, case .draft(let draft) = card.body, draft.rev == rev,
      let id = draft.xDestinationToReview
    {
      tap["reviewedPostId"] = .string(id)
    }
    if let named = earlier.removeValue(forKey: card.id), named.rev == rev {
      tap["despite"] = .array(named.ids.map(JSONValue.string))
    }
    let said: JSONValue
    do { said = try await host.now(Self.answer(card, tap)) } catch DaemonError.refused(let body) {
      guard let why = await refused(body, card.id, rev) else { throw DaemonError.refused(body) }
      problem = why
      return
    }
    guard let given: HandoffAnswer = Self.read(said) else { throw DaemonError.unreadable }
    // The card tells at once where the text is. Messages stays open for as long as the owner likes.
    composing = Task { await show(given, of: card, in: place) }
  }

  private func show(_ given: HandoffAnswer, of card: CardRecord, in place: ByHandPlace) async {
    switch place {
    case .messages: await showMessages(given, of: card)
    case .x:
      if let page = Self.pageOfX(given.url), await host.browse(page) { return }
      problem = "X could not be opened. Nothing was posted."
      await notSent(given, of: card)
    }
  }

  /// X's own page and no other, whatever came back: the words of the draft are in this address.
  static func pageOfX(_ address: String?) -> URL? {
    guard let url = address.flatMap(URL.init(string:)), url.scheme == "https",
      url.host() == "x.com", url.port == nil, url.user() == nil, url.path().hasPrefix("/intent/")
    else { return nil }
    return url
  }

  private func showMessages(_ given: HandoffAnswer, of card: CardRecord) async {
    let request = ComposeRequest(participants: given.participants, text: given.text)
    switch await host.compose(request) {
    case .opened: return
    case .copied:
      done = DoneLine("Messages is open and the text is copied. Paste it there.")
      return
    case .closed: break
    case .failed:
      if case .draft(let draft) = card.body, draft.mayHaveGone != nil || !draft.earlier.isEmpty {
        problem = "Messages could not be opened. Check Messages for an earlier copy."
      } else {
        problem = "Messages could not be opened. Nothing was sent."
      }
    }
    await notSent(given, of: card)
  }

  private func notSent(_ given: HandoffAnswer, of card: CardRecord) async {
    do {
      try await host.queue(
        Self.answer(card, ["action": .string("not_sent"), "handoffId": .string(given.id)]))
    } catch { problem = Words.problem(error) }
  }

  /// Why nothing opens, where this card knows more than the code of the refusal.
  private func refused(_ body: ErrorBody, _ card: CardId, _ rev: Int) async -> String? {
    switch body.code {
    case .duplicateUnresolved where body.details?["hold"] != nil:
      // On X no second tap lets it go: only the owner's word about the copy that is in doubt does.
      return
        "One like this may be on X already. Look there, and say on its card whether it is there."
    case .policyBlocked where body.details?["why"] == .string("x_must_look"):
      return Self.lookFirst
    case .duplicateUnresolved:
      let copies: [EarlierCopy] = body.details?["earlier"].flatMap(Self.read) ?? []
      guard !copies.isEmpty else { return nil }
      // Only a second tap, after the owner has read this, names them.
      earlier[card] = (rev, copies.map(\.id))
      return
        "An earlier copy may have gone. Look in Messages first. If it is not there, tap the same button once more."
    case .conflict:
      guard case .object(let handoff)? = body.details?["handoff"],
        case .string(let device)? = handoff["deviceId"]
      else { return nil }
      return "This text is already open \(await place(of: device))."
    default: return nil
    }
  }

  public nonisolated static let lookFirst =
    "Your Mac went back to older data. Look at your newest posts on X once, and it posts again."

  /// "on this Mac", or on the device that the owner calls so.
  public func place(of device: DeviceId) async -> String {
    if device == host.thisDevice { return "on this \(Compat.deviceWord)" }
    return await host.name(of: device).map { "on \($0)" } ?? "on another device"
  }

  private static func answer(_ card: CardRecord, _ fields: JSONObject) -> Mutation {
    Mutation(
      kind: .answer, route: "POST /cards/\(card.id)/answer", body: ["answer": .object(fields)],
      threadId: card.threadId, cardId: card.id)
  }

  private static func read<T: Decodable>(_ value: JSONValue) -> T? {
    (try? JSONEncoder().encode(value)).flatMap { try? JSONDecoder().decode(T.self, from: $0) }
  }
}

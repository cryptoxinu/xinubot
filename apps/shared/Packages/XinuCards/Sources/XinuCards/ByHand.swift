import Foundation
import XinuCompat
import XinuPlatform
import XinuProtocol
import XinuStore
import XinuSync

/// A text that the owner sends themself, from the Messages of this device (R-108). The Mac gives the text out first,
/// and only what came back is shown in Messages: neither a second device nor the bot can send it meanwhile. Nothing here
/// says that it went. The owner does, or the Mac finds it in Messages.
extension Stage {
  func openInMessages(_ card: CardRecord, rev: Int) async throws {
    var tap: JSONObject = ["action": .string("handoff"), "rev": .integer(Int64(rev))]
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
    composing = Task { await show(given, of: card) }
  }

  private func show(_ given: HandoffAnswer, of card: CardRecord) async {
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
    do {
      try await host.queue(
        Self.answer(card, ["action": .string("not_sent"), "handoffId": .string(given.id)]))
    } catch { problem = Words.problem(error) }
  }

  /// Why Messages stays closed, where this card knows more than the code of the refusal.
  private func refused(_ body: ErrorBody, _ card: CardId, _ rev: Int) async -> String? {
    switch body.code {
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

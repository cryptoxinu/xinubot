import XinuCards
import XinuProtocol
import XinuStore

/// The question whether a person or a program writes, answered on its notice. What the owner types goes to who asked,
/// word for word, and "Take over" leaves the talk to them. The phone asks to be unlocked, so that nobody else answers.
enum WhoWritesNotices: NoticeKind {
  /// As the daemon calls it, and the option as it stands on the card.
  static let id = "who_writes"
  static let takeOver = "Take over"
  private static let answer = "answer"

  static let category = NoticeCategory(
    id: id,
    actions: [
      .init(id: answer, title: "Answer", needsUnlock: true, takesText: true),
      .init(id: "take_over", title: takeOver, needsUnlock: true),
    ])

  static func mutation(_ reply: NoticeReply) -> Mutation? {
    let said: JSONObject
    switch reply.action {
    case answer:
      guard let text = reply.text, text.contains(where: { !$0.isWhitespace }) else { return nil }
      said = ["text": .string(text)]
    case "take_over":
      said = ["option": .string(takeOver)]
    default:
      return nil
    }
    return Mutation(
      kind: .answer, route: "POST /cards/\(reply.notice)/answer",
      body: ["answer": .object(said)], cardId: reply.notice)
  }
}

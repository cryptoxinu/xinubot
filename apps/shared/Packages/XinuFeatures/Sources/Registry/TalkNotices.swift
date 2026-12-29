import XinuCards
import XinuPlatform
import XinuProtocol
import XinuStore
import XinuSync

/// An answer that the owner types or says into a notice. A Watch that wears the same notices offers it too, without an app
/// of its own. It is a message like any other, and says by which way it came.
private func message(_ reply: NoticeReply) -> Mutation? {
  guard reply.action == answers.id, let words = said(reply),
    case .thread(let thread)? = reply.url.flatMap(AppLink.init)
  else { return nil }
  return Client.message(words, in: thread)
}
private let answers = NoticeCategory.Action(
  id: "say", title: "Answer", needsUnlock: true, takesText: true)
private func said(_ reply: NoticeReply) -> String? {
  let words = reply.text?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
  return words.isEmpty ? nil : words
}

/// A bot has answered the owner.
enum AnswerNotices: NoticeKind {
  static let category = NoticeCategory(id: "answer", actions: [answers])
  static func mutation(_ reply: NoticeReply) -> Mutation? { message(reply) }
}

/// Work that the owner did not just ask for has ended.
enum ResultNotices: NoticeKind {
  static let category = NoticeCategory(id: "result", actions: [answers])
  static func mutation(_ reply: NoticeReply) -> Mutation? { message(reply) }
}

/// A bot asks something. The Mac knows an option by its words too.
enum QuestionNotices: NoticeKind {
  static let category = NoticeCategory(id: CardKind.question.rawValue, actions: [answers])
  static func mutation(_ reply: NoticeReply) -> Mutation? {
    guard reply.action == answers.id, let words = said(reply),
      case .card(let card, _)? = reply.url.flatMap(AppLink.init)
    else { return nil }
    return Mutation(
      kind: .answer, route: "POST /cards/\(card)/answer",
      body: ["answer": .object(["text": .string(words)])], cardId: card)
  }
}

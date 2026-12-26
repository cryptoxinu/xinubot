import XinuCards
import XinuProtocol
import XinuStore

/// "Deny" on the notice of an approval. It is the only thing that a notice can answer: a no needs no face and permits
/// nothing. A yes is given in the app, on the sheet that shows what is signed.
enum ApprovalNotices: NoticeKind {
  static let category = NoticeCategory(
    id: CardKind.approval.rawValue,
    actions: [.init(id: "deny", title: "Deny", needsUnlock: true)])

  static func mutation(_ reply: NoticeReply) -> Mutation? {
    guard reply.action == "deny", let action = reply.actionId else { return nil }
    return Mutation(
      kind: .denial, route: "POST /actions/\(action)/decision",
      body: ["decision": .string("deny")], cardId: reply.notice)
  }
}

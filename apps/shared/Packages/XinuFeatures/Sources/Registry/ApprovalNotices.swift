import XinuCards
import XinuProtocol
import XinuStore

/// "Not now" on the notice of an approval, as on its card. It is the only thing that a notice can answer: it needs no
/// face and permits nothing. A yes is given in the app, on the sheet that shows what is signed.
enum ApprovalNotices: NoticeKind {
  static let category = NoticeCategory(
    id: CardKind.approval.rawValue,
    actions: [.init(id: "deny", title: "Not now", needsUnlock: true)])

  static func mutation(_ reply: NoticeReply) -> Mutation? {
    guard reply.action == "deny", let action = reply.actionId else { return nil }
    return Mutation(
      kind: .denial, route: "POST /actions/\(action)/decision",
      body: ["decision": .string("deny")], cardId: reply.notice)
  }
}

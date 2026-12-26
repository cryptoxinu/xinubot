import XinuCards
import XinuProtocol
import XinuStore

/// What the owner does with a message that was said already.
enum MessageAct {
  /// No bot finds it or what was kept from it. The words stay in the talk, where a notice has the undo.
  static func forget(_ message: MessageId, in thread: ThreadId) -> ActionEffect {
    .now(
      Mutation(
        kind: .other, route: "POST /memory/forget",
        body: [
          "refs": .array([.string(message)]), "reason": .string("On a message in a talk"),
        ], threadId: thread))
  }

  /// The sheet shows all that goes, and the owner signs it there.
  static func purge(_ ref: String) -> ActionEffect {
    .open(surface: purgeSheet, ["refs": ref])
  }

  static let purgeSheet = "purge"
}

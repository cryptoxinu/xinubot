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

/// What the menu of a message can have, from top to bottom.
enum MessageOffer: Equatable {
  case copy, quote, notes, secondOpinion, goOn, save, forget

  /// `isEarlier`: it was said in the thread that this one goes on from. What changes it is done there, where its undo
  /// stands.
  static func on(_ message: MessageRecord, isEarlier: Bool) -> [MessageOffer] {
    let isSaid = [.owner, .bot].contains(message.role)
    let canChange = isSaid && !isEarlier && message.tap == nil && !message.words.isEmpty
    var offers: [MessageOffer] = [.copy]
    let isOfBot = message.role == .bot || message.isOfGuest
    if isOfBot { offers.append(.quote) }
    if isOfBot, message.tap == nil, message.words.contains(where: { !$0.isWhitespace }) {
      offers.append(.notes)
    }
    if canChange, message.role == .bot, message.runId != nil, message.beside != true {
      offers.append(.secondOpinion)
    }
    if isSaid { offers.append(.goOn) }
    if canChange, message.role == .owner, !message.holdsSaved { offers.append(.save) }
    if canChange { offers.append(.forget) }
    return offers
  }
}

extension MessageRecord {
  var words: String { MarkedText.words(of: blocks) }

  /// The label of the button, where this message is a tap on a view.
  var tap: String? {
    for case .viewAction(let block) in blocks { return block.label }
    return nil
  }

  /// The words of a bot that answered in this talk from a thread of its own.
  var isOfGuest: Bool { role == .peer && guest != nil }

  var holdsSaved: Bool {
    blocks.contains {
      if case .text(let text) = $0 {
        text.ranges?.contains { $0.kind == .vault } == true
      } else {
        false
      }
    }
  }
}

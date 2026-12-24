import Look
import SwiftUI
import XinuCards
import XinuProtocol

/// Nothing has changed yet: the owner says where the account goes, or which of two stays (rule 47).
struct ChoicePage: View {
  let flow: ConnectionFlow
  let asked: SignInAnswer

  var body: some View {
    let words = ConnectionWords.Choice(asked, row: flow.row)
    AskSheet {
      VaultFace(service: flow.name)
      Say(words.question, font: Letters.note, colour: Tint.ink)
    } buttons: {
      BigPill(words.move, id: "choice.move") { await flow.choose(.move) }
      BigPill(words.keep, .pale, id: "choice.keep") { await flow.choose(.keep) }
      WordButton("Use another account", .ink, id: "choice.another") {
        Task { await flow.signInOnceMore() }
      }
      WordButton("Cancel", id: "choice.cancel") { Task { await flow.choose(.cancel) } }
    }
  }
}

extension ConnectionWords {
  struct Choice: Equatable {
    let question: String
    let move: String
    let keep: String

    init(_ asked: SignInAnswer, row: ConnectionView?) {
      let shown = asked.shown ?? ""
      let here = row?.space ?? "personal"
      if asked.why == .otherAccount {
        let mine = row?.label ?? ""
        question = another(shown, mine)
        move = "Add \(shown)"
        keep = "Keep only \(mine)"
      } else if let old = asked.takenIn {
        question = taken(shown, in: old, here)
        move = "Move to \(Words.space(here))"
        keep = "Keep in \(Words.space(old))"
      } else {
        let other = here == "work" ? "personal" : "work"
        question = looksLike(shown, other)
        move = "Move to \(Words.space(other))"
        keep = "Keep in \(Words.space(here))"
      }
    }
  }

  /// What the owner sends to whoever runs their organisation (rule 16).
  static func request(_ service: ServiceView?, name: String) -> String {
    if let own = service?.guide?.steps.first(where: { $0.kind == .admin })?.text { return own }
    let reads =
      service?.can.map { " It reads \(things($0.reads).replacing("your ", with: "my "))." } ?? ""
    return
      "Please allow the app “Xinu Bot” for my \(name) account.\(reads) It runs on my own Mac, and it asks me before it sends or changes anything."
  }
}

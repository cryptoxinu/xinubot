import Look
import SwiftUI
import XinuCards
import XinuProtocol

/// The bot that reads what the owner writes down by hand.
struct Adding: Identifiable {
  let by: Slug
  var id: Slug { by }
}

/// Something the owner wants the bots to know, in their own words.
struct AddSheet: View {
  let save: (String) async throws -> AddFactAnswer.Status
  @State private var words = ""
  @State private var isBusy = false
  @State private var problem: String?
  /// It is not in the list right away, so this stays until the owner has read why.
  @State private var note: String?
  @FocusState private var isTyping: Bool
  @Environment(\.dismiss) private var dismiss

  var body: some View {
    AskSheet(alignment: .leading) {
      VStack(alignment: .leading, spacing: Space.s) {
        Text("What should they know?").font(Letters.heading).accessibilityAddTraits(.isHeader)
        if let note {
          Text(verbatim: note).font(Letters.message).foregroundStyle(Tint.text2)
            .accessibilityIdentifier("add.note")
        } else {
          TextField("I am allergic to peanuts", text: $words, axis: .vertical)
            .font(Letters.message).entryLook().lineLimit(1...Size.fieldLines).focused($isTyping)
            .accessibilityLabel(Text("What should they know?"))
            .accessibilityIdentifier("add.text")
          if said.count > Self.longest {
            Text("That is too long for one thing. Write it in two.").font(Letters.second)
              .foregroundStyle(Tint.text2)
          }
          if let problem {
            Text(verbatim: problem).font(Letters.second).foregroundStyle(Tint.danger)
              .accessibilityIdentifier("add.problem")
          }
        }
      }
      .foregroundStyle(Tint.ink).fixedSize(horizontal: false, vertical: true)
    } buttons: {
      if note == nil {
        Pill("Keep it", size: .large, id: "add.save", action: keep)
          .disabled(isBusy || said.isEmpty || said.count > Self.longest)
        WordButton("Cancel", id: "add.close") { dismiss() }
      } else {
        Pill("Done", size: .large, id: "add.done") { dismiss() }
      }
    }
    .onAppear { isTyping = true }
    .accessibilityElement(children: .contain).accessibilityIdentifier("add")
  }

  private static let longest = 500
  private var said: String { words.trimmingCharacters(in: .whitespacesAndNewlines) }

  private func keep() {
    isBusy = true
    Task {
      do {
        note = Self.note(try await save(said))
        if note == nil { dismiss() }
      } catch { problem = Words.problem(error) }
      isBusy = false
    }
  }

  /// Nil: it stands in the list now.
  static func note(_ status: AddFactAnswer.Status) -> String? {
    switch status {
    case .applied: nil
    case .duplicate: "That is known already."
    case .queued: "It waits for your yes in “Needs you”."
    case .unknown: "Your Mac took it. Look in the list for what became of it."
    }
  }
}

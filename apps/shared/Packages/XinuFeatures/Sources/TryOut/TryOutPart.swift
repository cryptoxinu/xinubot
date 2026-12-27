import Look
import SwiftUI

/// The card about the try-out on the page about updates.
struct TryOutPart: View {
  let look: TryOutLook
  /// Whether its bots may answer, and the version that is not installed yet, if it is that one.
  let make: (Bool, String?) -> Void
  let startAgain: (String) -> Void
  let open: () -> Void
  let delete: (String?) -> Void
  /// It costs something, so it begins as no.
  @State private var answers = false
  @State private var isNew = true
  /// The copy that the owner is asked about. The page may show another one before they have answered.
  @State private var goes: Going?
  private struct Going { let id: String? }

  var body: some View {
    UpdateCard(title: "Try-out", id: "update.tryout") {
      ForEach(Array(look.lines.enumerated()), id: \.offset) { index, line in
        Text(verbatim: line).foregroundStyle(index == 0 ? Tint.ink : Tint.text2)
      }
      if let offered = look.offered {
        Toggle(isOn: $isNew) { Text("With the new version \(offered), before you install it") }
          .frame(minHeight: Size.touch)
          .accessibilityIdentifier("update.tryout.new")
      }
      if let limit = look.limit {
        Toggle(isOn: $answers) { Text("Its bots may answer, for up to \(limit)") }
          .frame(minHeight: Size.touch)
          .accessibilityIdentifier("update.tryout.answers")
      }
      if look.step != nil || look.canDelete {
        ButtonRow {
          if let step = look.step {
            Pill(Self.words(step), .pale, size: .small, id: "update.tryout.step") {
              switch step {
              case .open: open()
              case .startAgain(let id): startAgain(id)
              case .make: make(answers, isNew ? look.offered : nil)
              }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
          }
          if look.canDelete {
            Pill("Delete", .danger, size: .small, id: "update.tryout.delete") {
              goes = Going(id: look.id)
            }
            .frame(maxWidth: .infinity, alignment: .leading)
          }
        }
        .padding(.top, Space.xs)
      }
    }
    .confirmationDialog(
      "Delete the try-out?",
      isPresented: Binding(get: { goes != nil }, set: { if !$0 { goes = nil } }),
      titleVisibility: .visible, presenting: goes
    ) { asked in
      Button("Delete it", role: .destructive) { delete(asked.id) }
    } message: { _ in
      Text("The copy and all that was said in it are then gone. Your bots stay as they are.")
    }
  }

  private static func words(_ step: TryOutLook.Step) -> LocalizedStringKey {
    switch step {
    case .make: "Make a try-out"
    case .startAgain: "Start it again"
    case .open: "Open it"
    }
  }
}

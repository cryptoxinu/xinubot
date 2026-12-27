import Look
import SwiftUI

/// The card about the try-out on the page about updates.
struct TryOutPart: View {
  let look: TryOutLook
  /// Whether its bots may answer, and the version that is not installed yet, if it is that one.
  let make: (Bool, String?) -> Void
  let open: () -> Void
  let delete: () -> Void
  /// It costs something, so it begins as no.
  @State private var answers = false
  @State private var isNew = true
  @State private var isAsking = false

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
              if step == .open { open() } else { make(answers, isNew ? look.offered : nil) }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
          }
          if look.canDelete {
            Pill("Delete", .danger, size: .small, id: "update.tryout.delete") { isAsking = true }
              .frame(maxWidth: .infinity, alignment: .leading)
          }
        }
        .padding(.top, Space.xs)
      }
    }
    .confirmationDialog(
      "Delete the try-out?", isPresented: $isAsking, titleVisibility: .visible
    ) {
      Button("Delete it", role: .destructive, action: delete)
    } message: {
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

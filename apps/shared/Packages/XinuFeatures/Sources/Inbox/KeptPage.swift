import Look
import SwiftUI
import XinuCards
import XinuCompat
import XinuStore
import XinuSync

/// What the owner wrote for a Mac before this one and never sent. Nothing sends it: it is here to be read and copied.
struct KeptPage: View {
  let workspace: Workspace
  let stage: Stage
  @State private var asks = false
  @Environment(\.dismiss) private var dismiss

  var body: some View {
    SidePage("Not sent", id: "kept") {
      VStack(spacing: Space.xl) {
        HeroWords(
          title: Text("You wrote this for the Mac before"),
          line: Text("This Mac was told nothing of it. Copy what you still need."))
        VStack(spacing: Space.l) {
          ForEach(workspace.kept) { item in
            VStack(alignment: .trailing, spacing: 0) {
              OwnerBubble(blocks: item.blocks, stage: stage)
              if let words = Self.words(item) {
                WordButton("Copy", .ink, id: "kept.copy") { Compat.copy(words) }
                  .frame(minHeight: Size.touch).padding(.horizontal, Space.l)
              }
            }
          }
        }
      }
      .padding(.horizontal, Space.l).padding(.top, Space.l)
    } buttons: {
      WordButton("Delete all of it", .danger, id: "kept.delete") { asks = true }
        .frame(minHeight: Size.touch)
        .confirmationDialog(
          "Delete what you never sent?", isPresented: $asks, titleVisibility: .visible
        ) {
          Button("Delete", role: .destructive) { delete() }
        }
    }
  }

  /// Nil for a picture alone, which has nothing to copy.
  static func words(_ item: OutboxItem) -> String? {
    let words = MarkedText.words(of: item.blocks)
    return words.isEmpty ? nil : words
  }

  private func delete() {
    Task {
      do {
        try await workspace.discardKept()
        dismiss()
      } catch { stage.problem = Words.problem(error) }
    }
  }
}

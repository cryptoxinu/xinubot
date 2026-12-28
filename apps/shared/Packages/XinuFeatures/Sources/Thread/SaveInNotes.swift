import Look
import SwiftUI

/// Hands words of a bot to the share sheet, where the owner picks Notes. No program reaches Notes on this device
/// (R-640), so nothing here says that anything was saved.
struct SaveInNotes: View {
  let words: String
  /// A menu has room for the line below. On a page it is one word to tap.
  var isInMenu = true

  nonisolated static func has(_ words: String) -> Bool { words.contains { !$0.isWhitespace } }

  var body: some View {
    ShareLink(item: words) {
      Label("Save in Notes", systemImage: "note.text")
      if isInMenu { Text("Pick Notes in the list that opens.") }
    }
    .accessibilityIdentifier("words.notes")
  }
}

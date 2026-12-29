import Look
import SwiftUI
import XinuCards
import XinuCompat
import XinuProtocol

/// What a long press or a click with the other button offers on a message. A view of its own, so a test can hear it.
struct MessageMenu: View {
  let message: MessageRecord
  let stage: Stage
  let quote: (String) -> Void
  var goOn: (() -> Void)?
  var isEarlier = false
  var secondOpinion: (() -> Void)?

  private var offers: [MessageOffer] { MessageOffer.on(message, isEarlier: isEarlier) }

  var body: some View {
    Button("Copy", systemImage: "doc.on.doc") { Compat.copy(message.words) }
    if offers.contains(.quote) {
      Button("Quote", systemImage: "text.quote") { quote(message.words) }
    }
    if offers.contains(.notes) {
      SaveInNotes(words: message.words)
    }
    if offers.contains(.secondOpinion), let secondOpinion {
      Button("Ask for a second opinion", systemImage: "text.bubble", action: secondOpinion)
        .accessibilityIdentifier("message.secondOpinion")
    }
    if offers.contains(.goOn) {
      Button {
        goOn?()
      } label: {
        Label("New thread from here", systemImage: "arrow.triangle.branch")
        Text("Begins with what was said up to this message.")
      }
      .disabled(goOn == nil)
    }
    if offers.contains(.save) {
      Button {
        Task { await stage.perform(VaultAct.save(message.id), card: nil) }
      } label: {
        Label("Save this", systemImage: "lock")
        Text("Moves this message to the vault.")
      }
    }
    if offers.contains(.forget) { forget }
  }

  /// The message itself stays in the talk, and its notice there has the undo.
  @ViewBuilder private var forget: some View {
    Divider()
    Button {
      Task { await stage.perform(MessageAct.forget(message.id, in: message.threadId), card: nil) }
    } label: {
      Label("Forget this", systemImage: "eye.slash")
      Text("No bot finds it again.")
    }
    if stage.catalog.hasSurface(MessageAct.purgeSheet) {
      Button("Delete for good", systemImage: "trash", role: .destructive) {
        Task { await stage.perform(MessageAct.purge(message.id), card: nil) }
      }
    }
  }
}

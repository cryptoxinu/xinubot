import Look
import SwiftUI
import XinuCards
import XinuCompat
import XinuProtocol
import XinuSync

/// The field of the composer under the lock. What is typed here is no message and no unsent text: it goes into the vault
/// at once, and the thread gets its stand-in.
struct LockedEntry: View {
  /// Goes up with each Return in the field of the words, which means both together.
  let returns: Int
  let send: (String) async throws -> Void
  let close: () -> Void
  @State private var secret = ""
  @State private var isSending = false
  @State private var problem: String?
  @FocusState private var isTyping: Bool
  @Environment(VaultDesk.self) private var desk: VaultDesk?

  var body: some View {
    VStack(alignment: .leading, spacing: Space.xs) {
      HStack(spacing: Space.s) {
        Image(systemName: "lock.fill").font(Letters.wordSymbol).foregroundStyle(Tint.text2)
          .accessibilityHidden(true)
        SecureField("Goes into your vault", text: $secret).textFieldStyle(.plain)
          .font(Letters.message).focused($isTyping).onSubmit(go).privacySensitive()
          .accessibilityLabel("Something secret, hidden").accessibilityIdentifier("composer.secret")
        Button("Close the lock", systemImage: "xmark", action: close)
          .labelStyle(.iconOnly).buttonStyle(.plain).font(Letters.wordSymbol)
          .foregroundStyle(Tint.text2).frame(minWidth: Size.target, minHeight: Size.target)
          .accessibilityIdentifier("composer.unlock")
        Button(action: go) { ComposerButton(.send, isReady: canSend).accessibilityLabel("Send") }
          .buttonStyle(.plain).disabled(!canSend).accessibilityIdentifier("composer.secret.send")
      }
      NotYet().padding(.bottom, problem == nil ? Space.s : 0)
      if let problem {
        Text(verbatim: problem).font(Letters.small).foregroundStyle(Tint.danger)
          .padding(.bottom, Space.s).accessibilityIdentifier("composer.secret.problem")
      }
    }
    .padding(.leading, Corner.menu).padding(.trailing, (Size.field - Size.fieldButton) / 2)
    .frame(minHeight: Size.field)
    .floating(.field)
    .onAppear { isTyping = true }
    .onDisappear {
      secret = ""
      close()
    }
    .onChange(of: returns) { if canSend { go() } else { isTyping = true } }
    .onChange(of: desk?.leaves) { secret = "" }
    .task(id: secret.isEmpty) {
      guard !secret.isEmpty else { return }
      try? await Task.sleep(for: Typed.patience)
      if !Task.isCancelled { secret = "" }
    }
  }

  private var canSend: Bool {
    !isSending && !secret.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
  }

  private func go() {
    guard canSend else { return }
    (isSending, problem) = (true, nil)
    Task {
      defer { isSending = false }
      do {
        try await send(secret.asSecret)
        secret = ""
        close()
      } catch { problem = Words.problem(error) }
    }
  }
}

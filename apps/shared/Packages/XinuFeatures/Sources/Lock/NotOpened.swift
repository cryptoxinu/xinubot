import Look
import SwiftUI
import XinuCards
import XinuSync

/// The owner put the question for their face away. The words are still in the field, and these are the ways on. "Send"
/// itself asks once more.
struct NotOpenedLine: View {
  let composer: ComposerState
  let send: () -> Void

  static let words = "Not sent yet. Send it again to show that it is you."

  var body: some View {
    VStack(alignment: .leading, spacing: Space.xs) {
      Text(verbatim: Self.words).font(Letters.small).foregroundStyle(Tint.text2)
        .accessibilityIdentifier("composer.not_opened")
      HStack(spacing: Space.l) {
        if hasPin {
          WordButton("Use your PIN", .ink, id: "composer.pin") {
            Task { if await composer.openWithPin() { send() } }
          }
        }
        WordButton("Send without it", .ink, id: "composer.unproved") {
          composer.goesUnproved = true
          send()
        }
        .accessibilityHint(Text("Your bot then asks you before it does anything important"))
      }
    }
    .frame(maxWidth: .infinity, alignment: .leading)
  }

  private var hasPin: Bool {
    guard let known = composer.workspace.lock?.known else { return false }
    return known.hasPin && !known.pinRests && composer.workspace.link.isLive
  }
}

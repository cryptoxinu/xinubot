import Look
import SwiftUI
import XinuCards
import XinuStore

/// Under what the bot says about an act: it went out because the owner had ordered it. A tap goes to that message, and
/// when it is gone the words stand alone.
struct OrderedLine: View {
  let order: OwnersOrder
  /// Below a bubble on the right.
  let isOwners: Bool
  let goThere: () -> Void

  var body: some View {
    Group {
      if order.message == nil {
        words
      } else {
        Button(action: goThere) {
          HStack(spacing: Space.tight) {
            words
            Image(systemName: "arrow.up").accessibilityHidden(true)
          }
          .frame(minHeight: Size.target).contentShape(.rect)
        }
        .buttonStyle(RowStyle())
        // The line is low and its area is not.
        .padding(.vertical, -Space.card)
        .accessibilityHint("Goes to your message")
      }
    }
    .accessibilityIdentifier("message.ordered")
    .font(Letters.small).foregroundStyle(Tint.text2)
    .padding(.horizontal, Space.l)
    .frame(maxWidth: .infinity, alignment: isOwners ? .trailing : .leading)
  }

  private var words: some View {
    Text(MarkedText.attributed(order.text)).exactly().multilineTextAlignment(.leading)
  }
}

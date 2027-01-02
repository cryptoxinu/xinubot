import Look
import SwiftUI

/// Rows below each other. Of a long list on a page only those are laid out that come near the screen.
struct RowStack<Content: View>: View {
  let count: Int
  @ViewBuilder let content: Content
  @Environment(\.kitForm) private var form
  @Environment(\.kitIsPicture) private var isPicture

  var body: some View {
    if count > KitSize.manyRows, form != .card, !isPicture {
      LazyVStack(alignment: .leading, spacing: 0) { content }
    } else {
      VStack(alignment: .leading, spacing: 0) { content }
    }
  }
}

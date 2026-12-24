import Look
import SwiftUI
import XinuCards

/// A list with the picked item beside it, for the vault and for what a bot can do.
struct ListAndItem<Header: View, Rows: View, Item: View>: View {
  let desk: Desk
  @ViewBuilder let header: Header
  @ViewBuilder let rows: Rows
  @ViewBuilder let item: Item

  var body: some View {
    HStack(spacing: 0) {
      VStack(spacing: 0) {
        header
        ScrollView { LazyVStack(alignment: .leading, spacing: 0) { rows } }
          .scrollEdgeEffectStyle(.soft, for: .vertical)
      }
      .frame(width: Size.list)
      item.frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
        .ground(.panel).clipped(to: .panel).besideTheTalk()
    }
  }
}

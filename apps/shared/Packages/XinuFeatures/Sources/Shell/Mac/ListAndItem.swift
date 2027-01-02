import Look
import SwiftUI
import XinuCards

/// A list with the picked item beside it, for the vault and for what a bot can do. A window too narrow for both shows
/// the list, and the item in its place once it was picked.
struct ListAndItem<Header: View, Rows: View, Item: View>: View {
  let desk: Desk
  @ViewBuilder let header: Header
  @ViewBuilder let rows: Rows
  @ViewBuilder let item: Item

  var body: some View {
    let isOne = desk.isOneAtATime
    HStack(spacing: 0) {
      if !isOne || !desk.showsItem {
        VStack(spacing: 0) {
          header
          ScrollView { LazyVStack(alignment: .leading, spacing: 0) { rows } }
            .scrollEdgeEffectStyle(.soft, for: .vertical)
        }
        .frame(width: isOne ? desk.width : Size.list)
      }
      if !isOne || desk.showsItem {
        item.frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
          .ground(.panel).clipped(to: .panel).besideTheTalk()
          .padding(.leading, isOne ? Space.s : 0).padding(.top, isOne ? Size.Mac.top : 0)
      }
    }
  }
}

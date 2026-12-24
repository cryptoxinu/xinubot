import Look
import SwiftUI
import XinuProtocol

/// One part at a time, under words of which one is in ink.
struct TabsView: View {
  let block: TabsBlock
  @Environment(KitModel.self) private var model
  @Environment(\.kitForm) private var form
  @Environment(\.dynamicTypeSize) private var size

  var body: some View {
    let id = model.state[block.id]?.text
    let open = block.tabs.firstIndex { ($0.id ?? $0.title) == id } ?? 0
    VStack(alignment: .leading, spacing: form == .card ? KitSpace.card : KitSpace.page) {
      if size.isAccessibilitySize {
        VStack(alignment: .leading, spacing: 0) { names(open) }
      } else {
        HStack(spacing: KitSpace.macPage) { names(open) }
      }
      if block.tabs.indices.contains(open) {
        ForEach(Array(model.blocks(block.tabs[open].blocks).enumerated()), id: \.offset) {
          BlockView(block: $1)
        }
      }
    }
  }

  private func names(_ open: Int) -> some View {
    ForEach(Array(block.tabs.enumerated()), id: \.offset) { place, tab in
      Button {
        model.set(block.id, to: .string(tab.id ?? tab.title))
      } label: {
        Text(verbatim: tab.title).letters(.tab)
          .foregroundStyle(place == open ? Tint.ink : Tint.text2).lineLimit(1)
      }
      .buttonStyle(RowStyle()).target(drawn: Size.pointer)
      .accessibilityAddTraits(place == open ? .isSelected : [])
    }
  }
}

/// Parts in a row that scrolls sideways.
struct StripView: View {
  let block: StripBlock
  @Environment(KitModel.self) private var model
  @Environment(\.dynamicTypeSize) private var size

  var body: some View {
    let blocks = model.blocks(block.blocks)
    if size.isAccessibilitySize {
      VStack(alignment: .leading, spacing: KitSpace.card) { each(blocks) }
    } else {
      StripScroll { each(blocks).frame(width: KitSize.stripItem, alignment: .topLeading) }
    }
  }

  private func each(_ blocks: [Block]) -> some View {
    ForEach(Array(blocks.enumerated()), id: \.offset) { BlockView(block: $1) }
  }
}

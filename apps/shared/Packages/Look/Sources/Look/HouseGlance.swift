import SwiftUI

/// One thing of the house as a widget draws it: smaller than its tile in Rooms, and still until the next time.
public struct GlanceTile: View {
  private let name: String
  private let line: String
  private let symbol: String
  private let look: KindDisc.Look
  @Environment(\.dynamicTypeSize) private var textSize

  public init(_ name: String, line: String, symbol: String, look: KindDisc.Look) {
    (self.name, self.line, self.symbol, self.look) = (name, line, symbol, look)
  }

  public var body: some View {
    HStack(spacing: Space.s) {
      Image(systemName: symbol).font(Letters.second).symbolRenderingMode(.monochrome)
        .dynamicTypeSize(...DynamicTypeSize.xxxLarge)
        .foregroundStyle(look == .on ? Tint.onInk : look == .unknown ? Tint.danger : Tint.ink)
        .opacity(look == .silent ? Fade.silent : 1)
        .frame(width: Self.disc, height: Self.disc)
        .background(look == .on ? Tint.ink : Tint.fillSoft, in: .circle)
        .accessibilityHidden(true)
      VStack(alignment: .leading, spacing: 0) {
        Text(verbatim: name).font(Letters.small.medium).foregroundStyle(Tint.ink)
        Text(verbatim: line).font(Letters.caption).foregroundStyle(Tint.text2)
      }
      .lineLimit(1).minimumScaleFactor(0.8)
      .frame(maxWidth: .infinity, alignment: .leading)
    }
    .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .leading)
    .contentShape(.rect)
    .accessibilityElement(children: .ignore)
    .accessibilityLabel(Text(verbatim: "\(name). \(line)"))
  }

  private static let disc: CGFloat = 28
}

/// The tiles of a widget, by columns. At the largest letters it has fewer of them and none that is cut.
public struct GlanceGrid<Item: Identifiable, Tile: View>: View {
  private let items: [Item]
  private let across: Int
  private let down: Int
  private let tile: (Item) -> Tile
  @Environment(\.dynamicTypeSize) private var textSize

  public init(
    _ items: [Item], across: Int, down: Int, @ViewBuilder tile: @escaping (Item) -> Tile
  ) {
    (self.items, self.across, self.down, self.tile) = (items, across, down, tile)
  }

  private var rows: Int { textSize.isAccessibilitySize ? min(down, 2) : down }

  public var body: some View {
    Grid(horizontalSpacing: Space.s, verticalSpacing: Space.xs) {
      ForEach(0..<rows, id: \.self) { row in
        GridRow {
          ForEach(0..<across, id: \.self) { column in
            let index = row * across + column
            if items.indices.contains(index) { tile(items[index]) } else { Color.clear }
          }
        }
      }
    }
    .frame(maxWidth: .infinity, maxHeight: .infinity)
  }
}

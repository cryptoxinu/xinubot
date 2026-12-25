import SwiftUI
import XinuCompat

/// Words and pills that flow like a sentence and break where a line ends.
public struct Sentence: Layout {
  private let gap: CGFloat
  private let line: CGFloat
  private let alignment: HorizontalAlignment

  /// `line` is the height of one line, so that pills in it never touch those of the next.
  public init(
    gap: CGFloat = Space.tight, line: CGFloat = Size.touch,
    alignment: HorizontalAlignment = .leading
  ) {
    self.gap = gap
    self.line = line
    self.alignment = alignment
  }

  private struct Line {
    var places: [(index: Int, x: CGFloat, size: CGSize)] = []
    var height: CGFloat
    var width: CGFloat { places.last.map { $0.x + $0.size.width } ?? 0 }
  }

  private func lines(_ width: CGFloat, _ subviews: Subviews) -> [Line] {
    var lines = [Line(height: line)]
    var x: CGFloat = 0
    for index in subviews.indices {
      let size = subviews[index].sizeThatFits(ProposedViewSize(width: width, height: nil))
      if x > 0, x + size.width > width {
        lines.append(Line(height: line))
        x = 0
      }
      lines[lines.count - 1].places.append((index, x, size))
      lines[lines.count - 1].height = max(lines[lines.count - 1].height, size.height)
      x += size.width + gap
    }
    return lines
  }

  public func sizeThatFits(
    proposal: ProposedViewSize, subviews: Subviews, cache: inout ()
  ) -> CGSize {
    let lines = lines(proposal.width ?? .infinity, subviews)
    return CGSize(
      width: lines.map(\.width).max() ?? 0, height: lines.reduce(0) { $0 + $1.height })
  }

  public func placeSubviews(
    in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()
  ) {
    var y = bounds.minY
    for line in lines(bounds.width, subviews) {
      let start = alignment == .center ? (bounds.width - line.width) / 2 : 0
      for place in line.places {
        subviews[place.index].place(
          at: CGPoint(x: bounds.minX + start + place.x, y: y + line.height / 2), anchor: .leading,
          proposal: ProposedViewSize(place.size))
      }
      y += line.height
    }
  }
}

/// The part of a sentence that can be changed. A tap offers the other words for it.
public struct InlinePill<Items: View>: View {
  private let title: String
  private let bot: BotFace?
  private let id: String
  private let items: Items

  public init(
    _ title: String, bot: BotFace? = nil, id: String, @ViewBuilder items: () -> Items
  ) {
    self.title = title
    self.bot = bot
    self.id = id
    self.items = items()
  }

  public var body: some View {
    Menu {
      items
    } label: {
      HStack(spacing: Compat.isPhone ? Space.xs : Space.tight) {
        if let bot { Avatar(bot, size: Size.Avatar.sentence) }
        Text(verbatim: title).font(Letters.note.medium)
        Image(systemName: "chevron.down").font(Letters.chevron).accessibilityHidden(true)
      }
      .foregroundStyle(Tint.ink)
      .padding(.leading, bot == nil ? Space.m : Space.tight).padding(.trailing, Space.ten)
      .frame(minHeight: Self.height)
      .background(Tint.fill, in: .capsule)
      .target(drawn: Self.height)
    }
    .menuIndicator(.hidden).buttonStyle(.plain).accessibilityIdentifier(id)
  }

  private static var height: CGFloat { Compat.isPhone ? 34 : 30 }
}

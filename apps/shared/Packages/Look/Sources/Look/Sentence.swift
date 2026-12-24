import SwiftUI

/// Words and pills that flow like a sentence and break where a line ends.
public struct Sentence: Layout {
  private let gap: CGFloat
  private let line: CGFloat
  private let between: CGFloat

  /// `line` is the least height of one line, and `between` what always lies between two, however tall they are.
  public init(gap: CGFloat = Space.tight, line: CGFloat = Size.touch, between: CGFloat = 0) {
    self.gap = gap
    self.line = line
    self.between = between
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
      width: lines.map(\.width).max() ?? 0,
      height: lines.reduce(0) { $0 + $1.height } + between * CGFloat(max(lines.count - 1, 0)))
  }

  public func placeSubviews(
    in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()
  ) {
    var y = bounds.minY
    for line in lines(bounds.width, subviews) {
      for place in line.places {
        subviews[place.index].place(
          at: CGPoint(x: bounds.minX + place.x, y: y + line.height / 2), anchor: .leading,
          proposal: ProposedViewSize(place.size))
      }
      y += line.height + between
    }
  }
}

/// The part of a sentence that can be changed. A tap offers the other words for it.
public struct InlinePill<Items: View>: View {
  private let title: String
  private let bot: BotLook?
  private let id: String
  private let items: Items

  public init(
    _ title: String, bot: BotLook? = nil, id: String, @ViewBuilder items: () -> Items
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
      InlineWords(title: title, bot: bot)
    }
    .buttonStyle(.plain).accessibilityIdentifier(id)
  }
}

/// How the part of a sentence that can be changed is drawn.
public struct InlineWords: View {
  private let title: String
  private let bot: BotLook?

  public init(title: String, bot: BotLook? = nil) {
    self.title = title
    self.bot = bot
  }

  public var body: some View {
    HStack(spacing: Space.xs) {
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

  private static var height: CGFloat { 34 }
}

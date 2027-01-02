import SwiftUI
import XinuCompat

/// Words and pills that flow like a sentence and break where a line ends.
public struct Sentence: Layout {
  private let gap: CGFloat
  private let line: CGFloat
  private let between: CGFloat
  private let alignment: HorizontalAlignment

  /// `line` is the least height of one line, and `between` what always lies between two, however tall they are.
  public init(
    gap: CGFloat = Space.tight, line: CGFloat = Size.touch, between: CGFloat = 0,
    alignment: HorizontalAlignment = .leading
  ) {
    self.gap = gap
    self.line = line
    self.between = between
    self.alignment = alignment
  }

  private struct Line {
    var places: [(index: Int, x: CGFloat, size: CGSize)] = []
    var height: CGFloat
    var width: CGFloat { places.last.map { $0.x + $0.size.width } ?? 0 }
  }

  private struct IsSpace: LayoutValueKey { static let defaultValue = false }

  /// The words can wrap around a control. VoiceOver reads the phrase once.
  @MainActor public static func words(_ text: String) -> some View {
    ForEach(Array(text.split(separator: " ").enumerated()), id: \.offset) { index, word in
      if index > 0 {
        Text(verbatim: " ").hidden().layoutValue(key: IsSpace.self, value: true)
      }
      Text(verbatim: String(word)).accessibilityLabel(Text(verbatim: text))
        .accessibilityHidden(index > 0)
    }
  }

  private func lines(_ width: CGFloat, _ subviews: Subviews) -> [Line] {
    var lines = [Line(height: line)]
    var x: CGFloat = 0
    var before: CGFloat = 0
    for index in subviews.indices {
      // Measure the space in the same font as its words. It disappears at a line break.
      if subviews[index][IsSpace.self] {
        before = subviews[index].sizeThatFits(.unspecified).width
        continue
      }
      let size = subviews[index].sizeThatFits(ProposedViewSize(width: width, height: nil))
      x += before
      if x > 0, x + size.width > width {
        lines.append(Line(height: line))
        x = 0
      }
      lines[lines.count - 1].places.append((index, x, size))
      lines[lines.count - 1].height = max(lines[lines.count - 1].height, size.height)
      x += size.width
      before = gap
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
      let start = alignment == .center ? (bounds.width - line.width) / 2 : 0
      for place in line.places {
        subviews[place.index].place(
          at: CGPoint(x: bounds.minX + start + place.x, y: y + line.height / 2), anchor: .leading,
          proposal: ProposedViewSize(place.size))
      }
      y += line.height + between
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
      InlineWords(title: title, bot: bot).room()
    }
    .menuIndicator(.hidden).buttonStyle(.plain).accessibilityIdentifier(id).asDrawn()
  }
}

/// How the part of a sentence that can be changed is drawn.
public struct InlineWords: View {
  private let title: String
  private let bot: BotFace?

  public init(title: String, bot: BotFace? = nil) {
    self.title = title
    self.bot = bot
  }

  public var body: some View {
    HStack(spacing: Compat.isPhone ? Space.xs : Space.tight) {
      if let bot { Avatar(bot, size: Size.Avatar.sentence) }
      Text(verbatim: title).exactly().font(Letters.note.medium)
      Image(systemName: "chevron.down").font(Letters.chevron).accessibilityHidden(true)
    }
    .foregroundStyle(Tint.ink)
    .padding(.leading, bot == nil ? Space.m : Space.tight).padding(.trailing, Space.ten)
    .padding(.vertical, Space.xs).frame(minHeight: Self.height)
    // At the largest letters it has more than one line, and the ends of a capsule would cut into them.
    .background(Tint.fill, in: .rect(cornerRadius: Self.height / 2))
  }

  private static var height: CGFloat { Compat.isPhone ? 34 : 30 }
}

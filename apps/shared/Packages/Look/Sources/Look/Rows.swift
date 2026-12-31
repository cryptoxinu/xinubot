import SwiftUI
import XinuCompat

/// Side by side, and one below the other at the largest text sizes, where two columns would break every word.
public struct Abreast<Content: View>: View {
  private let alignment: VerticalAlignment
  private let spacing: CGFloat
  private let content: Content
  @Environment(\.dynamicTypeSize) private var textSize

  public init(
    alignment: VerticalAlignment = .center, spacing: CGFloat, @ViewBuilder content: () -> Content
  ) {
    self.alignment = alignment
    self.spacing = spacing
    self.content = content()
  }

  public var body: some View {
    let layout =
      textSize.isAccessibilitySize
      ? AnyLayout(VStackLayout(alignment: .leading, spacing: Space.xs))
      : AnyLayout(HStackLayout(alignment: alignment, spacing: spacing))
    layout { content }
  }
}

/// The words that can be tapped under a row, side by side from the left, and below each other where they do not fit. A word
/// takes only the place that is drawn, so the room between two of them is kept here.
public struct ActRow<Words: View>: View {
  private let words: Words

  public init(@ViewBuilder words: () -> Words) { self.words = words() }

  public var body: some View {
    ViewThatFits(in: .horizontal) {
      HStack(spacing: Space.l) { words }.fixedSize()
      VStack(alignment: .leading, spacing: Space.l) { words }
    }
  }
}

/// A row of a page: a picture, a name, a line, and what stands at its end.
public struct ListRow<Picture: View, End: View>: View {
  private let title: Text
  private let line: Text?
  private let isWhole: Bool
  private let isBeside: Bool
  private let picture: Picture
  private let end: End
  @Environment(\.dynamicTypeSize) private var textSize
  /// As tall as a line of the name, so that beside many of them the picture stands at the first.
  @ScaledMetric(relativeTo: .body) private var firstLine = Size.key

  /// `isWhole`: an address stands in the title, so it takes as many lines as it needs. `isBeside`: at the end stands a
  /// sign and no word, which stays beside the name at every size of the letters.
  public init(
    _ title: Text, line: Text? = nil, isWhole: Bool = false, isBeside: Bool = false,
    @ViewBuilder picture: () -> Picture,
    @ViewBuilder end: () -> End = { EmptyView() }
  ) {
    self.title = title
    self.line = line
    self.isWhole = isWhole
    self.isBeside = isBeside
    self.picture = picture()
    self.end = end()
  }

  public var body: some View {
    let isLarge = textSize.isAccessibilitySize
    HStack(alignment: isLarge ? .top : .center, spacing: Space.card) {
      picture.frame(minHeight: isLarge ? firstLine : nil)
      if isBeside, isLarge {
        // Only the name makes room for the sign. Long words of the line would break beside it.
        VStack(alignment: .leading, spacing: 0) {
          HStack(alignment: .firstTextBaseline, spacing: Space.card) {
            name.frame(maxWidth: .infinity, alignment: .leading)
            sign
          }
          second
        }
      } else {
        Abreast(alignment: .center, spacing: Space.card) {
          VStack(alignment: .leading, spacing: 0) {
            name
            second
          }
          .frame(maxWidth: .infinity, alignment: .leading)
          sign
        }
      }
    }
    .padding(.horizontal, Space.page).padding(.vertical, Space.ten)
    .frame(minHeight: Size.row)
  }

  private var name: some View {
    title.font(Letters.message.medium).foregroundStyle(Tint.ink)
      .lineLimit(isWhole || textSize.isAccessibilitySize ? nil : 1)
  }

  @ViewBuilder private var second: some View {
    if let line { line.font(Letters.second).foregroundStyle(Tint.text2) }
  }

  private var sign: some View { end.font(Letters.second).foregroundStyle(Tint.text2) }
}

/// The word over a group of rows.
public struct GroupLabel: View {
  private let title: LocalizedStringKey
  private let note: String?

  public init(_ title: LocalizedStringKey, note: String? = nil) {
    self.title = title
    self.note = note
  }

  public var body: some View {
    Abreast(alignment: .firstTextBaseline, spacing: Space.s) {
      Text(title).font(Letters.second.semibold).accessibilityAddTraits(.isHeader)
        .frame(maxWidth: .infinity, alignment: .leading)
      if let note { Text(verbatim: note).font(Letters.small).foregroundStyle(Tint.text2) }
    }
    .lines(.page)
    .foregroundStyle(Tint.ink)
    .padding(.horizontal, Space.page)
    .padding(.top, Compat.isPhone ? Corner.menu : Space.card).padding(.bottom, Space.xs)
  }
}

/// Facts below each other, with a line between two of them.
public struct Facts<Rows: View>: View {
  private let rows: Rows

  public init(@ViewBuilder rows: () -> Rows) { self.rows = rows() }

  public var body: some View {
    VStack(spacing: 0) {
      Group(subviews: rows) { all in
        ForEach(all) { row in
          if row.id != all.first?.id { Hairline() }
          row
        }
      }
    }
  }
}

/// A fact on a card or a sheet: what it is, and beside it the fact.
public struct FactRow<Value: View>: View {
  private let label: Text
  private let value: Value
  @ScaledMetric(relativeTo: .subheadline) private var width = Size.factLabel
  @Environment(\.dynamicTypeSize) private var textSize

  public init(_ label: Text, @ViewBuilder value: () -> Value) {
    self.label = label
    self.value = value()
  }

  public var body: some View {
    Abreast(alignment: .firstTextBaseline, spacing: Space.card) {
      label.foregroundStyle(Tint.text2)
        .frame(width: textSize.isAccessibilitySize ? nil : width, alignment: .leading)
      value.foregroundStyle(Tint.ink).frame(maxWidth: .infinity, alignment: .leading)
    }
    .font(Letters.act)
    .padding(.vertical, Compat.isPhone ? Corner.tile : Space.ten)
    .accessibilityElement(children: .combine)
  }
}

/// Who a message comes from and goes to: the word and the address in one line, a hairline below.
public struct AddressRow: View {
  private let label: LocalizedStringKey
  private let value: AttributedString

  public init(_ label: LocalizedStringKey, _ value: AttributedString) {
    self.label = label
    self.value = value
  }

  public var body: some View {
    VStack(spacing: 0) {
      Abreast(alignment: .firstTextBaseline, spacing: Space.s) {
        Text(label).foregroundStyle(Tint.text2)
        // An address is never cut, however large its letters are.
        Text(address: value).foregroundStyle(Tint.ink).fixedSize(horizontal: false, vertical: true)
          .frame(maxWidth: .infinity, alignment: .leading)
      }
      .font(Letters.second).padding(.vertical, Space.ten)
      Hairline()
    }
    .accessibilityElement(children: .combine)
  }
}

/// The head of a card about a piece of work: its name, and a line that says how far it is.
public struct CardHead: View {
  private let title: Text
  private let line: Text?

  public init(_ title: Text, line: Text?) {
    self.title = title
    self.line = line
  }

  public var body: some View {
    VStack(alignment: .leading, spacing: Space.hair) {
      title.font(Letters.message.semibold).foregroundStyle(Tint.ink)
      if let line { line.font(Letters.small).foregroundStyle(Tint.text2) }
    }
    .accessibilityElement(children: .combine)
  }
}

/// What a card is about, with its tile: a name and a line or two.
public struct TileRow: View {
  private let symbol: String
  private let title: Text
  private let line: Text?

  public init(_ symbol: String, title: Text, line: Text? = nil) {
    self.symbol = symbol
    self.title = title
    self.line = line
  }

  public var body: some View {
    HStack(alignment: line == nil ? .center : .top, spacing: Space.m) {
      Tile(symbol)
      VStack(alignment: .leading, spacing: Space.hair) {
        title.font(Letters.message.medium).foregroundStyle(Tint.ink)
        if let line { line.font(Letters.second).foregroundStyle(Tint.text2) }
      }
      .fixedSize(horizontal: false, vertical: true)
      .frame(maxWidth: .infinity, alignment: .leading)
    }
    .accessibilityElement(children: .combine)
  }
}

/// Takes half a point, and is drawn as thick as one pixel at least: on a plain screen half a pixel is a whole one or none,
/// and every second line of a list would be gone.
public struct Hairline: View {
  @Environment(\.displayScale) private var displayScale

  public init() {}
  public var body: some View {
    Color.clear.frame(height: Size.line)
      .overlay(alignment: .top) {
        Rectangle().fill(Tint.hairline).frame(height: max(Size.line, 1 / max(displayScale, 1)))
      }
      .accessibilityHidden(true)
  }
}

/// One step of a piece of work.
public struct StepRow<More: View>: View {
  private let state: StepState
  private let text: Text
  private let note: Text?
  private let bot: BotFace
  private let more: More
  /// As tall as a line, so that the mark stands beside the first one.
  @ScaledMetric(relativeTo: .callout) private var mark = Size.mark

  /// `note` says why it waits or failed. `more` stands below, as far in as the words.
  public init(
    _ text: Text, _ state: StepState, note: Text? = nil, bot: BotFace,
    @ViewBuilder more: () -> More = { EmptyView() }
  ) {
    self.text = text
    self.state = state
    self.note = note
    self.bot = bot
    self.more = more()
  }

  public var body: some View {
    VStack(alignment: .leading, spacing: Space.tight) {
      HStack(alignment: .top, spacing: Space.m) {
        picture.dynamicTypeSize(...DynamicTypeSize.xxxLarge)
          .frame(width: mark, height: mark)
          .accessibilityHidden(true)
        VStack(alignment: .leading, spacing: Space.hair) {
          text.font(state.isNow ? Letters.message.medium : Letters.message)
            .foregroundStyle(state.isNow ? Tint.ink : Tint.text2)
          if let note { note.font(Letters.small).foregroundStyle(Tint.text2) }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
      }
      .accessibilityElement(children: .combine)
      .accessibilityValue(state.word)
      more.padding(.leading, mark + Space.m)
    }
  }

  @ViewBuilder private var picture: some View {
    switch state {
    case .done:
      Image(systemName: "checkmark").font(Letters.caption.medium).foregroundStyle(Tint.text2)
    case .now: Avatar(bot, state: .working, size: Size.mark)
    case .waiting: Image(systemName: "clock").font(Letters.wordSymbol).foregroundStyle(Tint.ink)
    case .toCome:
      Circle().strokeBorder(Tint.faint, lineWidth: ring)
        .frame(width: Size.emptyRing, height: Size.emptyRing)
    case .leftOut:
      Image(systemName: "minus").font(Letters.caption.medium).foregroundStyle(Tint.text2)
    case .failed:
      Image(systemName: "exclamationmark").font(Letters.wordSymbol).foregroundStyle(Tint.danger)
    }
  }
}

private let ring: CGFloat = 1.5

public enum StepState: Sendable {
  case done, now, waiting, toCome, leftOut, failed

  fileprivate var isNow: Bool { self == .now || self == .waiting }

  fileprivate var word: LocalizedStringKey {
    switch self {
    case .done: "Done"
    case .now: "Now"
    case .waiting: "Waiting"
    case .toCome: "To come"
    case .leftOut: "Left out"
    case .failed: "Did not work"
    }
  }
}

public enum PlaceMark: Sendable { case done, working, next, needsOwner }

/// One place that a task looks at, with its state in words.
public struct PlaceRow<End: View>: View {
  private let place: String
  private let words: Text
  private let mark: PlaceMark
  private let bot: BotFace
  private let end: End

  public init(
    _ place: String, words: Text, mark: PlaceMark, bot: BotFace,
    @ViewBuilder end: () -> End = { EmptyView() }
  ) {
    self.place = place
    self.words = words
    self.mark = mark
    self.bot = bot
    self.end = end()
  }

  public var body: some View {
    HStack(spacing: Space.m) {
      Group {
        switch mark {
        case .done:
          Image(systemName: "checkmark").font(Letters.caption.medium).foregroundStyle(Tint.text2)
        case .working: Avatar(bot, state: .working, size: Size.mark)
        case .next:
          Circle().strokeBorder(Tint.faint, lineWidth: Size.line * 3)
            .frame(width: Size.emptyRing, height: Size.emptyRing)
        case .needsOwner: Image(systemName: "lock").foregroundStyle(Tint.ink)
        }
      }
      .font(Letters.wordSymbol).dynamicTypeSize(...DynamicTypeSize.xxxLarge)
      .frame(minWidth: Size.mark, minHeight: Size.mark)
      .accessibilityHidden(true)
      VStack(alignment: .leading, spacing: 0) {
        Text(verbatim: place).font(Letters.message.medium).foregroundStyle(Tint.ink)
        words.font(mark == .needsOwner ? Letters.small.semibold : Letters.small)
          .foregroundStyle(mark == .needsOwner ? Tint.ink : Tint.text2)
      }
      .frame(maxWidth: .infinity, alignment: .leading)
      end
    }
    .frame(minHeight: Self.height)
    .accessibilityElement(children: .combine)
  }

  private static var height: CGFloat { Compat.isPhone ? 52 : 44 }
}

/// One offer beside others: what it is and where it was seen, and what it costs with what comes on top.
public struct ComparisonRow: View {
  private let option: String
  private let source: String
  private let total: String
  private let onTop: String?
  private let isPick: Bool

  public init(option: String, source: String, total: String, onTop: String?, isPick: Bool) {
    self.option = option
    self.source = source
    self.total = total
    self.onTop = onTop
    self.isPick = isPick
  }

  public var body: some View {
    Abreast(alignment: .top, spacing: Space.m) {
      VStack(alignment: .leading, spacing: Space.hair) {
        Abreast(alignment: .center, spacing: Space.s) {
          Text(verbatim: option).font(Letters.second.medium)
          if isPick { Tag("Pick") }
        }
        Text(verbatim: source).font(Letters.small).foregroundStyle(Tint.text2)
      }
      .frame(maxWidth: .infinity, alignment: .leading)
      VStack(alignment: .trailing, spacing: Space.hair) {
        Text(verbatim: total).font(Letters.second.semibold).monospacedDigit()
        if let onTop { Text(verbatim: onTop).font(Letters.small).foregroundStyle(Tint.text2) }
      }
    }
    .foregroundStyle(Tint.ink)
    .padding(.vertical, Space.ten)
    .accessibilityElement(children: .ignore).accessibilityAddTraits(.words)
    .accessibilityLabel(
      [option, total, onTop, source, isPick ? "picked" : nil].compactMap(\.self)
        .joined(separator: ", "))
  }
}

public struct Tag: View {
  private let title: LocalizedStringKey

  public init(_ title: LocalizedStringKey) { self.title = title }

  public var body: some View {
    Text(title).font(Letters.tiny).lineLimit(1).fixedSize().foregroundStyle(Tint.onInk)
      .padding(.horizontal, Space.s).padding(.vertical, Space.hair)
      .background(Tint.ink, in: .capsule)
  }
}

/// How far a piece of work is.
public struct ProgressBar: View {
  private let part: Double

  public init(_ part: Double) { self.part = part }

  public var body: some View {
    Capsule().fill(Tint.fill).frame(height: Size.bar)
      .overlay(alignment: .leading) {
        GeometryReader { place in
          Capsule().fill(Tint.ink).frame(width: place.size.width * min(1, max(0, part)))
        }
      }
      .accessibilityElement()
      .accessibilityLabel("Progress")
      .accessibilityValue(Text(verbatim: Percent.words(part: part)))
  }
}

import SwiftUI
import XinuCompat

/// The bar over a page: no ground and no line, only shapes on glass that the content scrolls under. At the largest text
/// sizes words under glass run into the name, so there the bar is solid.
public struct HeaderBar<Leading: View, Middle: View, Trailing: View>: View {
  private let leading: Leading
  private let middle: Middle
  private let trailing: Trailing
  private let isOverPicture: Bool
  @Environment(\.headerLead) private var lead
  @Environment(\.dynamicTypeSize) private var textSize

  /// Large words that pass below the glass cannot be told from its own, so then it stands on the page. Over a picture
  /// there are no such words.
  public init(
    isOverPicture: Bool = false,
    @ViewBuilder leading: () -> Leading = { EmptyView() },
    @ViewBuilder middle: () -> Middle = { EmptyView() },
    @ViewBuilder trailing: () -> Trailing = { EmptyView() }
  ) {
    self.isOverPicture = isOverPicture
    self.leading = leading()
    self.middle = middle()
    self.trailing = trailing()
  }

  public var body: some View {
    // Closer than the container's own distance the shapes would flow into each other at rest.
    GlassEffectContainer(spacing: Space.xs) {
      HStack(spacing: Compat.isPhone ? Space.s : Space.tight) {
        // What stands alone in the glass gets the frame of the whole bar for VoiceOver, and can keep it when others come.
        // So each part has a frame of its own there.
        leading.accessibilityElement(children: .contain)
        middle.accessibilityElement(children: .contain)
        Spacer(minLength: 0)
        trailing.accessibilityElement(children: .contain)
      }
    }
    // The name grows downwards while its bot works, and the page below stays where it is.
    .frame(minHeight: Compat.isPhone ? Size.headerLive : Size.header, alignment: .top)
    .padding(.leading, lead).padding(.horizontal, Compat.isPhone ? Space.l : Space.m)
    .padding(.top, Compat.isPhone ? Size.headerTop : Size.Mac.headerTop)
    .background {
      if textSize.isAccessibilitySize, !isOverPicture { Tint.canvas.ignoresSafeArea(edges: .top) }
    }
  }
}

extension EnvironmentValues {
  /// How much of the header at its left belongs to buttons that the window draws over it.
  @Entry public var headerLead: CGFloat = 0
}

/// The bot of a chat, or a page that it made: its face, and its name or the title of the page. While it works, the pill
/// grows a line that names the task.
public struct NamePill: View {
  private let bot: BotFace
  private let title: String?
  private let state: AvatarState
  private let line: String?
  private let id: String
  private let action: () -> Void
  @Environment(\.dynamicTypeSize) private var textSize
  @Environment(\.accessibilityReduceMotion) private var reduceMotion

  public init(
    _ bot: BotFace, title: String? = nil, state: AvatarState, line: String? = nil, id: String,
    action: @escaping () -> Void
  ) {
    self.bot = bot
    self.title = title
    self.state = state
    self.line = line
    self.id = id
    self.action = action
  }

  public var body: some View {
    let isLive = line != nil
    let isLargest = textSize.isAccessibilitySize
    let height = isLargest ? Size.headerLargest : isLive ? Size.headerLive : Size.header
    Button(action: action) {
      Group {
        if Compat.isPhone {
          HStack(spacing: Space.s) {
            Avatar(
              bot, state: state, size: isLive ? Size.Avatar.headerLive : Size.Avatar.header,
              isHead: true)
            VStack(alignment: .leading, spacing: 0) {
              Text(verbatim: title ?? bot.name)
                .font(isLive ? Letters.second.medium : Letters.message.medium)
                .foregroundStyle(Tint.ink).nameLines()
              if let line, !isLargest {
                Text(verbatim: line).font(Letters.small).foregroundStyle(Tint.text2).lineLimit(1)
                  .transition(.opacity)
              }
            }
          }
          .dynamicTypeSize(...DynamicTypeSize.accessibility3)
          .padding(.leading, Space.s).padding(.trailing, isLive ? Corner.menu : Space.l)
          .frame(minHeight: height)
        } else {
          beside
        }
      }
      .lineLimit(1)
      .contentShape(.capsule)
      .floating(.pill)
    }
    .buttonStyle(.plain)
    .animation(Motion.unless(reduceMotion, Motion.settle), value: isLive)
    .accessibilityAddTraits(.isHeader)
    .accessibilityLabel(
      [title, bot.name, state.word, line].compactMap(\.self).joined(separator: ", ")
    )
    .accessibilityHint("Opens its page")
    .accessibilityIdentifier(id)
  }

  /// On the Mac the task stands beside the name, and the pill keeps its height.
  private var beside: some View {
    ViewThatFits(in: .horizontal) {
      if let line {
        HStack(spacing: Space.paragraph) {
          named
          Text(verbatim: line).font(Letters.row.weight(.regular)).foregroundStyle(Tint.text2)
            .frame(idealWidth: Size.Mac.step, alignment: .leading)
        }
        .transition(.opacity)
      }
      named
    }
    .padding(.leading, Space.tight).padding(.trailing, Space.m)
    .frame(height: Size.header)
  }

  private var named: some View {
    HStack(spacing: Space.paragraph) {
      Avatar(bot, state: state, size: Size.Avatar.macHeader, isHead: true)
      Text(verbatim: title ?? bot.name).font(Letters.row).foregroundStyle(Tint.ink)
    }
    .layoutPriority(1)
  }
}

/// The title of a page that is no chat. A page that a bot made has the face of the bot beside it, and on the Mac a
/// quiet note, such as when it was read.
public struct TitlePill: View {
  private let bot: BotFace?
  private let title: Text
  private let note: String?
  @Environment(\.dynamicTypeSize) private var textSize

  public init(_ title: LocalizedStringKey) {
    self.title = Text(title)
    (bot, note) = (nil, nil)
  }

  public init(_ bot: BotFace, title: String, note: String? = nil) {
    self.bot = bot
    self.title = Text(verbatim: title)
    self.note = Compat.isPhone ? nil : note
  }

  public var body: some View {
    HStack(spacing: Space.s) {
      if let bot {
        Avatar(
          bot, size: Compat.isPhone ? Size.Avatar.header : Size.Avatar.macHeader, isHead: true)
      }
      title.font(Compat.isPhone ? Letters.message.medium : Letters.row)
        .foregroundStyle(Tint.ink).nameLines()
      if let note {
        Text(verbatim: note).font(Letters.second).foregroundStyle(Tint.text2)
          .lineLimit(1).fixedSize()
      }
    }
    .dynamicTypeSize(...DynamicTypeSize.accessibility3)
    .padding(.leading, bot == nil ? side : Space.s)
    .padding(.trailing, bot == nil ? side : Compat.isPhone ? Space.l : Space.card)
    .frame(minHeight: textSize.isAccessibilitySize ? Size.headerLargest : Size.header)
    .floating(.pill)
    .accessibilityElement(children: .ignore)
    .accessibilityLabel(
      [title, bot.map { Text(verbatim: $0.name) }, note.map { Text(verbatim: $0) }]
        .compactMap(\.self).reduce(nil) { whole, part in
          whole.map { Text("\($0), \(part)") } ?? part
        }
        ?? title
    )
    .accessibilityAddTraits(.isHeader)
  }

  private var side: CGFloat {
    Compat.isPhone ? Corner.menu : Space.card
  }
}

/// One sentence of the app under the header, with at most one act.
public struct Banner<Act: View>: View {
  private let symbol: String?
  private let text: Text
  private let act: Act

  public init(
    _ text: Text, symbol: String? = nil, @ViewBuilder act: () -> Act = { EmptyView() }
  ) {
    self.text = text
    self.symbol = symbol
    self.act = act()
  }

  public var body: some View {
    HStack(spacing: Space.s) {
      if let symbol {
        Image(systemName: symbol).font(Letters.wordSymbol).accessibilityHidden(true)
      }
      text.font(Letters.detail.medium)
      act
    }
    .foregroundStyle(Tint.ink)
    .dynamicTypeSize(...DynamicTypeSize.accessibility3)
    .padding(.leading, Corner.tile).padding(.trailing, Space.card).padding(.vertical, Space.s)
    .frame(minHeight: Size.banner)
    .floating(.field)
  }
}

/// The head of a page, and every page that has nothing on it: an avatar, a title and a line.
public struct Hero: View {
  private let bot: BotFace
  private let state: AvatarState
  private let size: CGFloat
  private let title: Text
  private let line: Text?

  public init(
    _ bot: BotFace, state: AvatarState = .idle, size: CGFloat = Size.Avatar.page, title: Text,
    line: Text? = nil
  ) {
    self.bot = bot
    self.state = state
    self.size = size
    self.title = title
    self.line = line
  }

  public var body: some View {
    VStack(spacing: 0) {
      Avatar(bot, state: state, size: size)
      HeroWords(title: title, line: line).padding(.top, Space.card)
    }
    .frame(maxWidth: Compat.isPhone ? .infinity : Size.Mac.hero)
    .frame(maxWidth: .infinity).padding(.horizontal, Space.xl)
  }
}

/// Before the first bot: one that is there, between two that could be.
public struct FirstBots: View {
  private let state: AvatarState
  public init(state: AvatarState) { self.state = state }

  public var body: some View {
    HStack(spacing: -Space.tight) {
      Avatar(Self.look(.hex), state: .asleep, size: Self.side)
      Avatar(Self.look(.egg), state: state, size: Self.middle).zIndex(1)
      Avatar(Self.look(.puff), state: .asleep, size: Self.side)
    }
  }

  private static var side: CGFloat { Compat.grown(64) }
  private static var middle: CGFloat { Compat.grown(88) }

  private static func look(_ shape: AvatarShape) -> BotFace {
    BotFace(slug: "first", name: "", shape: shape, colour: .tomato)
  }
}

public struct HeroWords: View {
  private let title: Text
  private let line: Text?

  public init(title: Text, line: Text?) {
    self.title = title
    self.line = line
  }

  public var body: some View {
    VStack(spacing: Space.xs) {
      title.titleLetters().foregroundStyle(Tint.ink).accessibilityAddTraits(.isHeader)
      if let line { line.font(Letters.message).foregroundStyle(Tint.text2) }
    }
    .multilineTextAlignment(.center)
  }
}

/// The canvas fading in behind what floats at the foot of a list.
public struct FlowFade: View {
  public init() {}

  public var body: some View {
    LinearGradient(
      colors: [Tint.canvas.opacity(0), Tint.canvas, Tint.canvas], startPoint: .top,
      endPoint: .bottom
    )
    .frame(height: Self.height).allowsHitTesting(false).accessibilityHidden(true)
  }

  private static var height: CGFloat { Compat.grown(132) }
}

/// "3 need you", with the bots that do.
public struct NeedPill: View {
  private let count: Int
  private let bots: [BotFace]
  private let isShort: Bool
  private let id: String
  private let action: () -> Void

  /// `isShort` leaves the number alone, for a sidebar whose foot has no room for the words.
  public init(
    count: Int, bots: [BotFace], isShort: Bool = false, id: String, action: @escaping () -> Void
  ) {
    self.count = count
    self.bots = bots
    self.isShort = isShort
    self.id = id
    self.action = action
  }

  public var body: some View {
    Button(action: action) {
      let words: LocalizedStringKey = count == 1 ? "1 needs you" : "\(count) need you"
      Group {
        if Compat.isPhone {
          HStack(spacing: Space.ten) {
            AvatarStack(bots: bots, size: Size.Avatar.inbox)
            Text(words).font(Letters.message.medium)
            Image(systemName: "chevron.right").font(Letters.chevron).accessibilityHidden(true)
          }
          .padding(.leading, Space.ten).padding(.trailing, Corner.menu)
          .frame(minHeight: Size.needPill)
        } else {
          HStack(spacing: Space.s) {
            AvatarStack(bots: Array(bots.prefix(1)), size: Size.Avatar.inline)
            Group { if isShort { Text(count, format: .number) } else { Text(words) } }
              .font(Letters.detail.medium).accessibilityLabel(words)
          }
          .padding(.leading, Corner.tileSmall).padding(.trailing, Space.m)
          .frame(minHeight: Size.Mac.needPill)
        }
      }
      .foregroundStyle(Tint.onInk)
      .dynamicTypeSize(...DynamicTypeSize.accessibility3)
      .background(Tint.ink, in: .capsule)
    }
    .buttonStyle(RowStyle()).accessibilityIdentifier(id)
  }
}

/// Up to three bots that stand a little over each other.
public struct AvatarStack: View {
  private let bots: [BotFace]
  private let size: CGFloat
  private let state: AvatarState

  public init(bots: [BotFace], size: CGFloat, state: AvatarState = .needs) {
    self.bots = Array(bots.prefix(3))
    self.size = size
    self.state = state
  }

  public var body: some View {
    HStack(spacing: -size * Self.overlap) {
      ForEach(bots, id: \.slug) { Avatar($0, state: state, size: size) }
    }
    .accessibilityHidden(true)
  }

  private static let overlap: CGFloat = 10 / 32
}

/// Where the owner looks for something, in the place of the header or on a page.
public struct SearchField: View {
  public enum Place: Sendable { case header, page }

  @Binding private var text: String
  private let isTyping: FocusState<Bool>.Binding
  private let place: Place
  private let id: String
  private let label: LocalizedStringKey

  public init(
    text: Binding<String>, isTyping: FocusState<Bool>.Binding, in place: Place = .header,
    id: String = "roster.search.text", label: LocalizedStringKey = "Search"
  ) {
    _text = text
    self.label = label
    (self.isTyping, self.place, self.id) = (isTyping, place, id)
  }

  public var body: some View {
    switch place {
    // The header keeps its height. On a page there is room for every size of the letters.
    case .header:
      field.dynamicTypeSize(...DynamicTypeSize.accessibility3)
        .frame(minHeight: Size.header).floating(.field)
    case .page:
      field.frame(minHeight: Size.field)
        .background(Tint.fillSoft, in: .rect(cornerRadius: Size.field / 2))
    }
  }

  private var field: some View {
    HStack(spacing: Space.s) {
      Image(systemName: "magnifyingglass").font(Letters.fieldSymbol).foregroundStyle(Tint.text2)
        .accessibilityHidden(true)
      TextField("Search", text: $text).textFieldStyle(.plain).font(Letters.message)
        .takesClicks(across: Space.card, down: Space.ten)
        .focused(isTyping).submitLabel(.search)
        .accessibilityLabel(label).accessibilityIdentifier(id)
    }
    .padding(.horizontal, Space.card).frame(maxWidth: .infinity)
  }
}

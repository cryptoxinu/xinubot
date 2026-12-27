import SwiftUI

/// A bot in the sidebar.
public struct SideRow: View {
  /// How loud the line of a bot is.
  public enum Rank: Sendable { case plain, unread, needs }

  let bot: BotFace
  let title: String
  private let state: AvatarState
  private let line: String
  private let rank: Rank
  private let time: String?

  public init(
    _ bot: BotFace, title: String? = nil, state: AvatarState, line: String, rank: Rank,
    time: String?
  ) {
    self.bot = bot
    self.title = title ?? bot.name
    self.state = state
    self.line = line
    self.rank = rank
    self.time = time
  }

  public var body: some View {
    HStack(spacing: Space.ten) {
      Avatar(bot, state: state, size: Size.Avatar.macRow)
      VStack(alignment: .leading, spacing: 0) {
        HStack(alignment: .firstTextBaseline, spacing: Space.tight) {
          Text(verbatim: title).font(Letters.row).lines(.row).foregroundStyle(Tint.ink)
            .frame(maxWidth: .infinity, alignment: .leading)
          if let time {
            Text(verbatim: time).font(Letters.caption).foregroundStyle(Tint.text2).fixedSize()
          }
        }
        Text(verbatim: line)
          .font(rank == .needs ? Letters.second.semibold : Letters.second).lines(.second)
          .foregroundStyle(rank == .plain ? Tint.text2 : Tint.ink)
          .contentTransition(.opacity)
      }
      .lineLimit(1)
    }
    .padding(.horizontal, Space.ten)
    .frame(minHeight: Size.Mac.row)
  }
}

/// A pinned bot, one of three beside each other. A dot and its bold name say that it needs the owner.
public struct SidePin: View {
  private let bot: BotFace
  private let state: AvatarState
  private let isOpen: Bool

  public init(_ bot: BotFace, state: AvatarState, isOpen: Bool) {
    self.bot = bot
    self.state = state
    self.isOpen = isOpen
  }

  public var body: some View {
    let needs = state == .needs
    VStack(spacing: Space.tight) {
      Avatar(bot, state: state, size: Size.Avatar.macPin)
      HStack(spacing: Space.xs) {
        if needs {
          Circle().frame(width: Size.Mac.waitingDot, height: Size.Mac.waitingDot)
        }
        Text(verbatim: bot.name).lineLimit(1)
      }
      .font(needs ? Letters.pinName.semibold : Letters.pinName).lines(.page)
      .foregroundStyle(needs || isOpen ? Tint.ink : Tint.text2)
    }
    .padding(.horizontal, Space.hair).padding(.top, Space.ten).padding(.bottom, Space.s)
    .frame(maxWidth: .infinity)
  }
}

/// The search of the sidebar and of a list.
public struct SideSearch: View {
  @Binding private var text: String
  private let isTyping: FocusState<Bool>.Binding
  private let id: String

  public init(text: Binding<String>, isTyping: FocusState<Bool>.Binding, id: String) {
    _text = text
    self.isTyping = isTyping
    self.id = id
  }

  public var body: some View {
    HStack(spacing: Space.s) {
      Image(systemName: "magnifyingglass").font(Letters.fieldSymbol).accessibilityHidden(true)
      TextField("Search", text: $text, prompt: Text("Search").foregroundStyle(Tint.text2))
        .textFieldStyle(.plain).font(Letters.row.weight(.regular)).foregroundStyle(Tint.ink)
        .focused(isTyping).accessibilityLabel("Search").accessibilityIdentifier(id)
    }
    .foregroundStyle(Tint.text2)
    .padding(.horizontal, Space.card).frame(minHeight: Size.Mac.search)
    .background(Tint.fillSoft, in: .capsule)
    .contentShape(.capsule).onTapGesture { isTyping.wrappedValue = true }
  }
}

/// A row of a list that has its item beside it.
public struct PickRow<Picture: View, End: View>: View {
  private let title: Text
  private let line: Text
  private let isPicked: Bool
  private let id: String
  private let action: () -> Void
  private let picture: Picture
  private let end: End

  public init(
    _ title: Text, line: Text, isPicked: Bool, id: String, action: @escaping () -> Void,
    @ViewBuilder picture: () -> Picture, @ViewBuilder end: () -> End
  ) {
    self.title = title
    self.line = line
    self.isPicked = isPicked
    self.id = id
    self.action = action
    self.picture = picture()
    self.end = end()
  }

  public var body: some View {
    Button(action: action) {
      HStack(spacing: Space.card) {
        picture
        VStack(alignment: .leading, spacing: 0) {
          title.font(Letters.row).lines(.row).foregroundStyle(Tint.ink)
          line.font(Letters.second).lines(.second).foregroundStyle(Tint.text2)
        }
        .lineLimit(1).frame(maxWidth: .infinity, alignment: .leading)
        end.font(Letters.second).foregroundStyle(Tint.text2)
      }
      .padding(.horizontal, Space.m).padding(.vertical, Space.s)
      .frame(minHeight: Size.Mac.row)
    }
    .buttonStyle(HoverStyle(.row, isOpen: isPicked))
    .padding(.horizontal, Space.s)
    .accessibilityAddTraits(isPicked ? .isSelected : [])
    .accessibilityIdentifier(id)
  }
}

/// The picture letter of a task, in a list of the Mac.
public struct SmallEmoji: View {
  private let emoji: String

  public init(_ emoji: String) { self.emoji = emoji }

  public var body: some View {
    Text(verbatim: emoji).font(Letters.smallEmoji).frame(
      width: Size.tileSmall, height: Size.tileSmall
    )
    .accessibilityHidden(true)
  }
}

import SwiftUI

/// The owner has the bot's computer: the picture on black, with controls of dark glass.
public struct TakeOver<Picture: View, Items: View>: View {
  private let bot: BotFace
  private let picture: Picture
  private let items: Items
  private let close: () -> Void
  private let handBack: () -> Void

  public init(
    bot: BotFace, close: @escaping () -> Void, handBack: @escaping () -> Void,
    @ViewBuilder picture: () -> Picture, @ViewBuilder items: () -> Items
  ) {
    self.bot = bot
    self.close = close
    self.handBack = handBack
    self.picture = picture()
    self.items = items()
  }

  public var body: some View {
    GeometryReader { place in
      let side = min(Size.Mac.fullSide, place.size.width / 14)
      VStack(spacing: Space.l) {
        ScreenPicture { picture }
          .padding(
            .horizontal, place.size.width >= Size.Mac.window.width ? Size.Mac.fullSide : side
          )
          .frame(maxHeight: .infinity, alignment: .top)
        Button(action: handBack) {
          Text("Hand back to \(bot.name)").font(Letters.note.medium)
            .foregroundStyle(Color(rgb: Tint.inkLight))
            .padding(.horizontal, Size.Mac.takeOverAvatar).frame(height: Size.Mac.fullPill)
            .background(Color.white, in: .capsule).contentShape(.capsule)
        }
        .buttonStyle(RowStyle()).accessibilityIdentifier("computer.hand_back")
      }
      .padding(.top, Size.Mac.fullTop).padding(.bottom, Size.Mac.fullFoot)
      .overlay(alignment: .top) { head }
    }
    .background(Color.black)
    .environment(\.colorScheme, .dark)
  }

  private var head: some View {
    HStack(spacing: Space.tight) {
      Button(action: close) { symbol("xmark") }
        .buttonStyle(.plain).help("Leave the full screen")
        .accessibilityLabel("Leave the full screen").accessibilityIdentifier("computer.close")
        .keyboardShortcut(.cancelAction)
      HStack(spacing: Space.paragraph) {
        Avatar(bot, state: .waiting, size: Size.Mac.takeOverAvatar)
        Text(verbatim: bot.name).font(Letters.row)
        Text("You’re in control").font(Letters.row.weight(.regular)).opacity(0.64)
      }
      .padding(.leading, Space.tight).padding(.trailing, Space.m)
      .frame(height: Size.Mac.fullButton)
      .background(Self.ground, in: .capsule)
      .accessibilityElement(children: .combine)
      Spacer()
      Menu {
        items
      } label: {
        symbol("ellipsis")
      }
      .buttonStyle(.plain).help("More").accessibilityLabel("More")
    }
    .foregroundStyle(Color.white)
    .padding(.horizontal, Space.page).padding(.top, Space.l)
  }

  private func symbol(_ name: String) -> some View {
    Image(systemName: name).font(Letters.headerSymbol)
      .frame(width: Size.Mac.fullButton, height: Size.Mac.fullButton)
      .background(Self.ground, in: .circle).contentShape(.circle)
  }

  private static var ground: Color { Color(rgb: 0x3C3C40).opacity(0.85) }
}

import SwiftUI
import XinuCompat

/// What stands beside the talk: a head with the bot, what it shows, and its acts at the foot.
public struct SidePanel<Content: View, Foot: View>: View {
  private let bot: BotFace
  private let state: AvatarState
  private let title: Text
  private let line: Text?
  private let isFull: Bool
  private let expand: (() -> Void)?
  private let close: () -> Void
  private let content: Content
  private let foot: Foot

  /// Without `expand` it has the whole window already.
  public init(
    _ bot: BotFace, state: AvatarState, title: Text, line: Text?, isFull: Bool = false,
    expand: (() -> Void)?, close: @escaping () -> Void, @ViewBuilder content: () -> Content,
    @ViewBuilder foot: () -> Foot = { EmptyView() }
  ) {
    self.bot = bot
    self.state = state
    self.title = title
    self.line = line
    self.isFull = isFull
    self.expand = expand
    self.close = close
    self.content = content()
    self.foot = foot()
  }

  public var body: some View {
    VStack(alignment: .leading, spacing: 0) {
      HStack(spacing: Space.ten) {
        Avatar(bot, state: state, size: Size.Mac.panelAvatar)
        VStack(alignment: .leading, spacing: 0) {
          title.font(Letters.row).foregroundStyle(Tint.ink).accessibilityAddTraits(.isHeader)
            .lineLimit(1)
          // It can be the name of a site, which is never cut.
          if let line { line.font(Letters.second).foregroundStyle(Tint.text2) }
        }
        .lines(.row)
        .frame(maxWidth: .infinity, alignment: .leading)
        if let expand {
          FlatButton(
            isFull ? "Beside the talk" : "Full screen",
            isFull ? "arrow.up.right.and.arrow.down.left" : "arrow.down.left.and.arrow.up.right",
            id: "panel.expand", action: expand)
        }
        FlatButton("Close", "xmark", id: "panel.close", action: close)
      }
      // Its own stack: without one the parts of a panel that covers the talk lie on top of each other.
      ScrollView {
        VStack(alignment: .leading, spacing: Space.s) { content }
          .frame(maxWidth: .infinity, alignment: .leading)
      }
      .scrollBounceBehavior(.basedOnSize).scrollClipDisabled()
      .frame(maxHeight: .infinity)
      .clipShape(PanelClip())
      HStack(spacing: Space.card) { foot }.padding(.top, Space.m)
    }
    .padding(.horizontal, Space.card).padding(.top, Space.m).padding(.bottom, Space.card)
    .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
    .ground(.panel)
  }
}

/// Cuts what scrolls at the head and at the foot, and leaves room at the sides for the shadow of a picture.
private struct PanelClip: Shape {
  func path(in rect: CGRect) -> Path { Path(rect.insetBy(dx: -Space.card, dy: 0)) }
}

/// The live picture of a screen, 16 to 10.
public struct ScreenPicture<Picture: View>: View {
  private let picture: Picture

  public init(@ViewBuilder picture: () -> Picture) { self.picture = picture() }

  public var body: some View {
    let shape = RoundedRectangle(cornerRadius: Corner.screen)
    Color.clear.aspectRatio(16 / 10, contentMode: .fit)
      .overlay { picture }
      .clipShape(shape)
      .overlay { shape.strokeBorder(Tint.hairline, lineWidth: Size.line) }
      .background {
        shape.inset(by: Space.s).fill(Tint.camera)
          .shadow(color: .black.opacity(0.35), radius: Space.m, y: Space.s)
      }
  }
}

extension View {
  /// The page of an item, beside the list it was picked from.
  public func itemPage() -> some View {
    padding(.horizontal, Space.xxl).padding(.vertical, Size.Mac.itemTop)
  }

  /// A value of an item in a field of its own, such as the number of a card.
  public func itemField() -> some View {
    padding(.horizontal, Space.l).padding(.vertical, Space.m)
      .lifted(.card, in: .rect(cornerRadius: Corner.screen))
  }

  /// A page of the phone in the wide middle of the window.
  @ViewBuilder public func pageWidth() -> some View {
    if Compat.isPhone {
      self
    } else {
      frame(maxWidth: Size.Mac.page).frame(maxWidth: .infinity)
    }
  }

  /// A panel stands this far from the edge of the window.
  public func besideTheTalk() -> some View {
    padding(.vertical, Space.s).padding(.trailing, Space.s)
  }

  /// The signed sheet of the Mac, which rises where the composer was.
  public func macSheet() -> some View {
    lifted(.pop, in: .rect(cornerRadius: Corner.macSheet))
  }

  /// The sidebar lying over a narrow window.
  public func floatingSidebar() -> some View {
    clipShape(.rect(cornerRadius: Corner.panel))
      .lifted(.pop, in: .rect(cornerRadius: Corner.panel), fill: Tint.side).padding(Space.s)
  }
}

extension View {
  /// What hangs under the menu bar or lies over other apps has the corners of a panel.
  public func panelShape() -> some View { clipShape(.rect(cornerRadius: Corner.panel)) }
}

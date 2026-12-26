import SwiftUI
import XinuCompat

/// The words of one side of a talk. It has no tail, no name and no time.
public struct Bubble<Words: View>: View {
  public enum Side: Sendable { case bot, owner }

  private let side: Side
  private let words: Words

  public init(from side: Side, @ViewBuilder words: () -> Words) {
    self.side = side
    self.words = words()
  }

  public var body: some View {
    words.font(Letters.message).lines(.talk)
      .foregroundStyle(side == .owner ? Tint.onInk : Tint.ink)
      .padding(.horizontal, Space.bubbleSide)
      .padding(.top, Space.bubbleTop).padding(.bottom, Space.bubbleFoot)
      .ground(side == .owner ? .ownerBubble : .bubble)
  }
}

extension Bubble where Words == BubbleText {
  public init(_ text: String, from side: Side) {
    self.init(from: side) { BubbleText(text) }
  }
}

public struct BubbleText: View {
  let text: String

  public init(_ text: String) { self.text = text }

  public var body: some View { Text(verbatim: text).textSelection(.enabled) }
}

/// What stands in a bubble or on a card in the place of a secret: an icon and its name, never the secret.
public struct SavedMark: View {
  private let symbol: String
  private let title: Text
  private let side: Bubble<BubbleText>.Side

  public init(_ symbol: String, _ title: Text, on side: Bubble<BubbleText>.Side) {
    self.symbol = symbol
    self.title = title
    self.side = side
  }

  public var body: some View {
    HStack(spacing: Space.tight) {
      Image(systemName: symbol).font(Letters.wordSymbol).accessibilityHidden(true)
      title.font(Letters.second.medium).multilineTextAlignment(.leading)
        .fixedSize(horizontal: false, vertical: true)
    }
    .foregroundStyle(side == .owner ? Tint.onInk : Tint.ink)
    .padding(.horizontal, Space.s).padding(.vertical, Space.hair)
    .frame(minHeight: Size.saved)
    .background(
      side == .owner ? Tint.chip : Tint.fill, in: .rect(cornerRadius: Corner.saved))
  }
}

/// The same with what can be done about it, one tap away.
public struct SavedChip<Items: View>: View {
  private let mark: SavedMark
  private let id: String
  private let items: Items

  public init(_ mark: SavedMark, id: String, @ViewBuilder items: () -> Items) {
    self.mark = mark
    self.id = id
    self.items = items()
  }

  public var body: some View {
    Menu {
      items
    } label: {
      mark.room()
    }
    .buttonStyle(.plain).accessibilityIdentifier(id).asDrawn()
  }
}

/// Lets a bubble or a card take its share of the width and no more, and puts it on its side. At the largest text
/// sizes it takes the whole width.
public struct TalkSide<Content: View>: View {
  private let isOwner: Bool
  private let isCard: Bool
  private let content: Content
  @Environment(\.dynamicTypeSize) private var textSize

  public init(isOwner: Bool, isCard: Bool = false, @ViewBuilder content: () -> Content) {
    self.isOwner = isOwner
    self.isCard = isCard
    self.content = content()
  }

  public var body: some View {
    ShareOfWidth(
      share: textSize.isAccessibilitySize || isCard && !Compat.isPhone
        ? 1 : (isOwner ? Size.ownerShare : Size.bubbleShare) / Self.inside,
      isTrailing: isOwner
    ) { content }
  }

  /// The shares are those of the screen the design is drawn on, and the talk starts 12 from its sides.
  private static var screen: CGFloat { 393 }
  private static var inside: CGFloat {
    Compat.isPhone ? (screen - 2 * Space.chatSide) / screen : 1
  }
}

private struct ShareOfWidth: Layout {
  let share: CGFloat
  let isTrailing: Bool

  func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
    guard let content = subviews.first else { return .zero }
    let width = proposal.width ?? content.sizeThatFits(.unspecified).width
    let offer = ProposedViewSize(width: (width * share).rounded(.up), height: nil)
    return CGSize(width: width, height: content.sizeThatFits(offer).height)
  }

  func placeSubviews(
    in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()
  ) {
    let offer = ProposedViewSize(width: (bounds.width * share).rounded(.up), height: nil)
    subviews.first?.place(
      at: CGPoint(x: isTrailing ? bounds.maxX : bounds.minX, y: bounds.minY),
      anchor: isTrailing ? .topTrailing : .topLeading, proposal: offer)
  }
}

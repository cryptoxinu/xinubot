import SwiftUI

/// A bot's picture: its colour with its symbol, or with its first letter.
public struct Face: View {
  private let bot: BotFace
  @ScaledMetric private var size: CGFloat

  public init(_ bot: BotFace, size: CGFloat = Size.faceSmall) {
    self.bot = bot
    _size = ScaledMetric(wrappedValue: size, relativeTo: .body)
  }

  public var body: some View {
    // It grows with the text, but never so far that it takes the text's place.
    let side = min(size, Size.faceLarge)
    Circle().fill(bot.colour.gradient)
      .overlay {
        Group {
          if let symbol = bot.symbol {
            Image(systemName: symbol).resizable().scaledToFit().frame(
              width: side * 0.5, height: side * 0.5)
          } else {
            Text(bot.letter).font(.system(size: side * 0.46, weight: .semibold, design: .rounded))
          }
        }
        .foregroundStyle(Tint.onFace)
      }
      .frame(width: side, height: side)
      .accessibilityHidden(true)
  }
}

/// A bot's picture and name, with a line below: at the head of a talk, of a turn and of a card.
public struct BotTitle: View {
  private let bot: BotFace
  private let line: String?

  public init(_ bot: BotFace, line: String? = nil) {
    self.bot = bot
    self.line = line
  }

  public var body: some View {
    HStack(spacing: Space.s) {
      Face(bot)
      VStack(alignment: .leading, spacing: 0) {
        Text(bot.name).font(Letters.name)
        if let line { Text(line).font(Letters.label).foregroundStyle(Tint.quiet) }
      }
    }
    .accessibilityElement(children: .combine)
    .accessibilityAddTraits(.isHeader)
  }
}

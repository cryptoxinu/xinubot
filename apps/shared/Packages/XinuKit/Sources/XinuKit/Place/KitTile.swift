import Look
import SwiftUI
import XinuProtocol

/// A view that the owner keeps, as a tile between other tiles: whose it is, what it is called, and what it says now.
public struct KitTile: View {
  private let name: String
  private let bot: BotFace
  private let model: KitModel?
  @Environment(\.dynamicTypeSize) private var size
  @ScaledMetric(relativeTo: .title2) private var letter: CGFloat = 1

  /// Without a `model` the view is not on this device yet, and the tile has its name alone.
  public init(_ name: String, bot: BotFace, model: KitModel?) {
    self.name = name
    self.bot = bot
    self.model = model
  }

  public var body: some View {
    WithClock { clock in
      let words = model.flatMap { LeadWords($0, clock) }
      VStack(alignment: .leading, spacing: Space.xs) {
        HStack(spacing: Space.s) {
          Avatar(bot, size: KitSize.tileAvatar)
          Text(verbatim: name).font(Letters.small.semibold).foregroundStyle(Tint.ink)
            .lineLimit(2).frame(maxWidth: .infinity, alignment: .leading)
        }
        Spacer(minLength: 0)
        if let words {
          Text(verbatim: words.lead).font(Letters.heading).foregroundStyle(Tint.ink)
            .lineLimit(words.line == nil ? 2 : 1).minimumScaleFactor(KitSize.tileShrink)
          if let line = words.line { note(line) }
        } else {
          note(clock.asOf(model) ?? "")
        }
      }
      .padding(Space.m)
      .frame(width: KitSize.tile.width * grown, alignment: .leading)
      .frame(minHeight: KitSize.tile.height * grown, alignment: .top)
      .clipped(to: .card).ground(.card)
      .accessibilityElement(children: .ignore)
      .accessibilityLabel(Text(verbatim: spoken(words, clock)))
    }
  }

  /// In the largest letters two tiles are as wide as the screen, and no wider.
  private var grown: CGFloat { min(max(letter, 1), KitSize.tileMost) }

  private func spoken(_ words: LeadWords?, _ clock: Clock) -> String {
    var parts = [name, bot.name, words?.lead, words?.line]
    if let model, case .old(let why) = model.freshness {
      parts.append(clock.asOf(model))
      switch why {
      case .cannotReach: parts.append(KitWords.cannotReach)
      case .because(let reason): parts.append(reason)
      case .notRefreshed: break
      }
    }
    return parts.compactMap(\.self).joined(separator: ", ")
  }

  private func note(_ words: String) -> some View {
    Text(verbatim: words).font(Letters.small).foregroundStyle(Tint.text2)
      .lineLimit(size.isAccessibilitySize ? 2 : 1)
  }
}

extension Clock {
  @MainActor fileprivate func asOf(_ model: KitModel?) -> String? {
    guard let model, let asOf = model.view.asOf else { return nil }
    return KitWords.asOf(read(asOf))
  }
}

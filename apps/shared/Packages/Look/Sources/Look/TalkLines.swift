import SwiftUI
import XinuCompat

/// Stands where the answer will appear and says the step.
public struct ProgressLine: View {
  private let bot: BotFace
  private let state: AvatarState
  private let words: String?

  public init(_ bot: BotFace, state: AvatarState, words: String?) {
    self.bot = bot
    self.state = state
    self.words = words
  }

  public var body: some View {
    HStack(spacing: Space.ten) {
      Avatar(bot, state: state, size: Size.Avatar.header)
      if let words {
        Text(verbatim: words).font(Letters.act).foregroundStyle(Tint.text2)
          .contentTransition(.opacity)
      }
    }
    .padding(.leading, Space.xs)
    .accessibilityElement(children: .ignore).accessibilityAddTraits(.words)
    .accessibilityLabel([bot.name, words ?? state.word].compactMap(\.self).joined(separator: ", "))
  }
}

/// The line under a message, with what can be done about it.
public struct FootLine<Act: View>: View {
  private let words: Text
  private let isDanger: Bool
  private let id: String
  private let act: Act

  public init(_ words: Text, isDanger: Bool = false, id: String = "", @ViewBuilder act: () -> Act) {
    self.words = words
    self.id = id
    self.isDanger = isDanger
    self.act = act()
  }

  public var body: some View {
    Abreast(alignment: .center, spacing: Space.ten) {
      words.foregroundStyle(isDanger ? Tint.danger : Tint.text2)
        .accessibilityIdentifier(id)
      act.font(Letters.small.medium).foregroundStyle(Tint.ink)
    }
    .font(Letters.small)
  }
}

/// An act in the line under a message.
public struct FootButton: View {
  private let title: LocalizedStringKey
  private let id: String
  private let action: () -> Void

  public init(_ title: LocalizedStringKey, id: String, action: @escaping () -> Void) {
    self.title = title
    self.id = id
    self.action = action
  }

  public var body: some View {
    Button(title, action: action)
      .buttonStyle(WordStyle(kind: .ink, font: Letters.small.medium))
      .accessibilityIdentifier(id).asDrawn()
  }
}

/// The day and the hour, or something that happened: small, grey and in the middle.
public struct EventLine: View {
  private let words: Text
  private let symbol: String?

  public init(_ words: Text, symbol: String? = nil) {
    self.words = words
    self.symbol = symbol
  }

  public var body: some View {
    HStack(spacing: Space.tight) {
      if let symbol { Image(systemName: symbol).accessibilityHidden(true) }
      words
    }
    .font(Letters.small).foregroundStyle(Tint.text2)
    .multilineTextAlignment(.center)
    .frame(maxWidth: .infinity)
  }
}

extension View {
  /// A small answer that hangs on the lower edge of a bubble, clear of its text.
  @ViewBuilder public func reaction(_ emoji: String?, isOwner: Bool = false) -> some View {
    if let emoji {
      overlay(alignment: isOwner ? .bottomTrailing : .bottomLeading) {
        ReactionBadge(emoji).padding(.horizontal, Space.card).offset(y: ReactionBadge.hang)
      }
      .padding(.bottom, ReactionBadge.hang)
    } else {
      self
    }
  }
}

public struct ReactionBadge: View {
  private let emoji: String

  public init(_ emoji: String) { self.emoji = emoji }

  public var body: some View {
    Text(verbatim: emoji).font(Letters.detail).dynamicTypeSize(...DynamicTypeSize.xxxLarge)
      .padding(.horizontal, Space.paragraph)
      .frame(minWidth: Self.size.width, minHeight: Self.size.height)
      .lifted(.card, in: .capsule)
      .accessibilityLabel("Reaction \(emoji)")
  }

  static var hang: CGFloat { Compat.grown(18) }
  private static var size: CGSize { CGSize(width: Compat.grown(34), height: Compat.grown(26)) }
}

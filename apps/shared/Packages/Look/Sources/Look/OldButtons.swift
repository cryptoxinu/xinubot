import SwiftUI

/// The names of the first look, drawn with the parts of this one. They go when the last module uses `Pill`.
public enum ButtonPlace: Sendable {
  case line, card, page

  var pill: PillSize {
    switch self {
    case .line: .small
    case .card: .regular
    case .page: .large
    }
  }
}

/// The head of a turn. The talk of the new look has none.
public struct BotTitle: View {
  private let bot: BotLook
  private let line: String?

  public init(_ bot: BotLook, line: String? = nil) {
    self.bot = bot
    self.line = line
  }

  public var body: some View {
    HStack(spacing: Space.s) {
      Avatar(bot, size: Size.Avatar.header)
      VStack(alignment: .leading, spacing: 0) {
        Text(bot.name).font(Letters.second.semibold)
        if let line { Text(line).font(Letters.caption).foregroundStyle(Tint.text2) }
      }
    }
    .accessibilityElement(children: .combine)
    .accessibilityAddTraits(.isHeader)
  }
}

public struct MainButton<Words: View>: View {
  private let pill: Pill<Words>

  public init(
    _ place: ButtonPlace, id: String, action: @escaping () -> Void, @ViewBuilder words: () -> Words
  ) {
    pill = Pill(.main, size: place.pill, id: id, action: action, words: words)
  }

  public var body: some View { pill }
}

public struct QuietButton<Words: View>: View {
  private let place: ButtonPlace
  private let isDanger: Bool
  private let id: String
  private let action: () -> Void
  private let words: Words

  public init(
    _ place: ButtonPlace, role: ButtonRole? = nil, id: String, action: @escaping () -> Void,
    @ViewBuilder words: () -> Words
  ) {
    self.place = place
    isDanger = role == .destructive
    self.id = id
    self.action = action
    self.words = words()
  }

  public var body: some View {
    if place == .page {
      Pill(isDanger ? .danger : .pale, size: .large, id: id, action: action) { words }
    } else {
      WordButton(isDanger ? .danger : .quiet, id: id, action: action) { words }
    }
  }
}

extension MainButton where Words == Text {
  public init(
    _ title: LocalizedStringKey, _ place: ButtonPlace = .page, id: String,
    action: @escaping () -> Void
  ) {
    self.init(place, id: id, action: action) { Text(title) }
  }
}

extension QuietButton where Words == Text {
  public init(
    _ title: LocalizedStringKey, _ place: ButtonPlace = .page, role: ButtonRole? = nil, id: String,
    action: @escaping () -> Void
  ) {
    self.init(place, role: role, id: id, action: action) { Text(title) }
  }
}

import SwiftUI

/// Where a button stands gives it its size.
public enum ButtonPlace: Sendable {
  /// At the end of a sentence, as wide as its words.
  case line
  /// Across a card.
  case card
  /// Across a page or a sheet.
  case page

  var font: Font {
    switch self {
    case .line: Letters.lineButton
    case .card: Letters.cardButton
    case .page: Letters.pageButton
    }
  }

  var height: CGFloat? {
    switch self {
    case .line: nil
    case .card: Size.cardButton
    case .page: Size.pageButton
    }
  }
}

private struct ButtonWords<Words: View>: View {
  let place: ButtonPlace
  let words: Words

  var body: some View {
    words.font(place.font)
      .frame(maxWidth: place == .line ? nil : .infinity, minHeight: place.height)
  }
}

/// The one thing to do next.
public struct MainButton<Words: View>: View {
  private let place: ButtonPlace
  private let id: String
  private let action: () -> Void
  private let words: Words

  public init(
    _ place: ButtonPlace, id: String, action: @escaping () -> Void, @ViewBuilder words: () -> Words
  ) {
    self.place = place
    self.id = id
    self.action = action
    self.words = words()
  }

  public var body: some View {
    Button(action: action) { ButtonWords(place: place, words: words) }
      .buttonStyle(.borderedProminent).buttonBorderShape(.capsule)
      .accessibilityIdentifier(id)
  }
}

/// Everything else that can be done.
public struct QuietButton<Words: View>: View {
  private let place: ButtonPlace
  private let role: ButtonRole?
  private let id: String
  private let action: () -> Void
  private let words: Words

  public init(
    _ place: ButtonPlace, role: ButtonRole? = nil, id: String, action: @escaping () -> Void,
    @ViewBuilder words: () -> Words
  ) {
    self.place = place
    self.role = role
    self.id = id
    self.action = action
    self.words = words()
  }

  public var body: some View {
    Button(role: role, action: action) { ButtonWords(place: place, words: words) }
      .quietLook().accessibilityIdentifier(id)
  }
}

/// A quiet button that offers more than one thing.
public struct QuietMenu<Words: View, Items: View>: View {
  private let place: ButtonPlace
  private let id: String
  private let items: Items
  private let words: Words

  public init(
    _ place: ButtonPlace, id: String, @ViewBuilder items: () -> Items,
    @ViewBuilder words: () -> Words
  ) {
    self.place = place
    self.id = id
    self.items = items()
    self.words = words()
  }

  public var body: some View {
    Menu {
      items
    } label: {
      ButtonWords(place: place, words: words)
    }
    .quietLook().accessibilityIdentifier(id)
  }
}

extension View {
  fileprivate func quietLook() -> some View {
    buttonStyle(.bordered).buttonBorderShape(.capsule)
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

/// One of several things to choose from, across the whole width.
public struct ChoiceRow: View {
  private let title: Text
  private let isChosen: Bool
  private let ground: Ground
  private let id: String
  private let action: () -> Void

  public init(
    _ title: Text, isChosen: Bool = false, on ground: Ground = .well, id: String,
    action: @escaping () -> Void
  ) {
    self.title = title
    self.isChosen = isChosen
    self.ground = ground
    self.id = id
    self.action = action
  }

  public var body: some View {
    Button(action: action) {
      HStack(alignment: .firstTextBaseline, spacing: Space.m) {
        Image(systemName: isChosen ? "largecircle.fill.circle" : "circle").foregroundStyle(.tint)
          .accessibilityHidden(true)
        title.multilineTextAlignment(.leading)
        Spacer(minLength: 0)
      }
      .padding(Space.m)
      .frame(minHeight: Size.touch)
      .ground(ground)
      .contentShape(.rect)
    }
    .buttonStyle(.plain)
    .accessibilityAddTraits(isChosen ? .isSelected : [])
    .accessibilityIdentifier(id)
  }
}

/// A symbol to tap, as large as a finger needs.
public struct IconLabel: View {
  private let title: LocalizedStringKey
  private let symbol: String
  private let font: Font

  public init(_ title: LocalizedStringKey, _ symbol: String, font: Font = Letters.pageButton) {
    self.title = title
    self.symbol = symbol
    self.font = font
  }

  public var body: some View {
    Label(title, systemImage: symbol).labelStyle(.iconOnly).font(font)
      .frame(minWidth: Size.touch, minHeight: Size.touch)
      .contentShape(.rect)
  }
}

/// The round button that sends, or stops what runs.
public struct SendLabel: View {
  private let title: LocalizedStringKey
  private let stops: Bool
  private let isReady: Bool

  public init(_ title: LocalizedStringKey, stops: Bool = false, isReady: Bool) {
    self.title = title
    self.stops = stops
    self.isReady = isReady
  }

  public var body: some View {
    Label(title, systemImage: stops ? "stop.circle.fill" : "arrow.up.circle.fill")
      .labelStyle(.iconOnly)
      .font(Letters.largeSymbol).imageScale(.medium)
      .symbolRenderingMode(.palette)
      .foregroundStyle(Tint.onBubble, isReady ? Tint.bubble : Tint.idle)
      .contentTransition(.symbolEffect(.replace))
      .frame(width: Size.touch, height: Size.touch)
      .contentShape(.circle)
  }
}

import SwiftUI

public enum PillKind: Sendable {
  /// The one main act of a screen or a card.
  case main
  case pale
  /// A pale one that stops or forgets.
  case danger

  func ground(isOn: Bool) -> Color {
    guard self == .main else { return Tint.fill }
    return isOn ? Tint.ink : Tint.ink.opacity(Fade.disabled)
  }

  /// Switched off they are paler and can still be read: they say what the last step will open.
  func words(isOn: Bool) -> Color {
    switch self {
    case .main: Tint.onInk
    case .pale: isOn ? Tint.ink : Tint.text2
    case .danger: isOn ? Tint.danger : Tint.text2
    }
  }
}

public enum PillSize: Sendable {
  case small, regular
  /// Across the page or the sheet.
  case large

  var height: CGFloat {
    switch self {
    case .small: Size.pillSmall
    case .regular: Size.pill
    case .large: Size.pillLarge
    }
  }

  var side: CGFloat {
    switch self {
    case .small: Space.m
    case .regular: Space.l
    case .large: Space.page
    }
  }

  var font: Font {
    switch self {
    case .small: Letters.detail.medium
    case .regular: Letters.act.medium
    case .large: Letters.note.medium
    }
  }
}

/// A capsule with the name of an act on it.
public struct Pill<Words: View>: View {
  private let kind: PillKind
  private let size: PillSize
  private let id: String
  private let action: () -> Void
  private let words: Words

  public init(
    _ kind: PillKind = .main, size: PillSize = .regular, id: String, action: @escaping () -> Void,
    @ViewBuilder words: () -> Words
  ) {
    self.kind = kind
    self.size = size
    self.id = id
    self.action = action
    self.words = words()
  }

  public var body: some View {
    Button(action: action) { words }
      .buttonStyle(PillStyle(kind: kind, size: size)).accessibilityIdentifier(id).asDrawn()
  }
}

extension Pill where Words == PillWords {
  public init(
    _ title: LocalizedStringKey, symbol: String? = nil, _ kind: PillKind = .main,
    size: PillSize = .regular, id: String, action: @escaping () -> Void
  ) {
    self.init(kind, size: size, id: id, action: action) {
      PillWords(title: Text(title), symbol: symbol)
    }
  }
}

/// A pill that opens the share sheet of the system with these words.
public struct SharePill: View {
  private let title: LocalizedStringKey
  private let symbol: String
  private let size: PillSize
  private let id: String
  private let words: String

  public init(
    _ title: LocalizedStringKey, symbol: String, size: PillSize = .regular, id: String,
    words: String
  ) {
    (self.title, self.symbol, self.size) = (title, symbol, size)
    (self.id, self.words) = (id, words)
  }

  public var body: some View {
    ShareLink(item: words) { PillWords(title: Text(title), symbol: symbol) }
      .buttonStyle(PillStyle(kind: .main, size: size)).accessibilityIdentifier(id).asDrawn()
  }
}

/// A pill that opens the share sheet of the system with a file. `name` stands there beside it.
public struct ShareFilePill<Item: Transferable>: View {
  private let title: LocalizedStringKey
  private let symbol: String
  private let kind: PillKind
  private let size: PillSize
  private let id: String
  private let item: Item
  private let name: String

  public init(
    _ title: LocalizedStringKey, symbol: String, _ kind: PillKind = .main,
    size: PillSize = .regular, id: String, item: Item, name: String
  ) {
    (self.title, self.symbol, self.kind, self.size) = (title, symbol, kind, size)
    (self.id, self.item, self.name) = (id, item, name)
  }

  public var body: some View {
    ShareLink(item: item, preview: SharePreview(Text(verbatim: name))) {
      PillWords(title: Text(title), symbol: symbol)
    }
    .buttonStyle(PillStyle(kind: kind, size: size)).accessibilityIdentifier(id).asDrawn()
  }
}

public struct PillWords: View {
  private let title: Text
  private let symbol: String?

  public init(title: Text, symbol: String? = nil) {
    self.title = title
    self.symbol = symbol
  }

  public var body: some View {
    HStack(spacing: Space.s) {
      if let symbol { Image(systemName: symbol).accessibilityHidden(true) }
      title
    }
  }
}

struct PillStyle: ButtonStyle {
  let kind: PillKind
  let size: PillSize
  @Environment(\.isBehind) private var isBehind
  @Environment(\.isEnabled) private var isEnabled
  @Environment(\.liesOverWords) private var liesOverWords
  @Environment(\.accessibilityReduceMotion) private var reduceMotion

  func makeBody(configuration: Configuration) -> some View {
    configuration.label.font(size.font)
      .multilineTextAlignment(.center)
      .foregroundStyle(kind.words(isOn: isEnabled || isBehind))
      .padding(.horizontal, size.side).padding(.vertical, Space.tight)
      .frame(maxWidth: size == .large ? .infinity : nil, minHeight: size.height)
      .background(
        kind.ground(isOn: isEnabled || isBehind), in: .rect(cornerRadius: size.height / 2)
      )
      .background(liesOverWords ? Tint.canvas : .clear, in: .rect(cornerRadius: size.height / 2))
      .opacity(configuration.isPressed ? Fade.pressed : 1)
      .animation(Motion.unless(reduceMotion, Motion.press), value: configuration.isPressed)
      .room()
  }
}

extension EnvironmentValues {
  @Entry var liesOverWords = false
}

extension View {
  /// For pills that float over a page that scrolls. A pale one is mostly clear, and what passes below would be read
  /// through it.
  public func overWords() -> some View { environment(\.liesOverWords, true) }
}

public enum WordKind: Sendable {
  case quiet, danger
  /// A line that leads on: "Undo", "Always at shop.example".
  case ink

  var colour: Color {
    switch self {
    case .quiet: Tint.text2
    case .danger: Tint.danger
    case .ink: Tint.ink
    }
  }
}

/// An act that is only a word.
public struct WordButton<Words: View>: View {
  private let kind: WordKind
  private let id: String
  private let action: () -> Void
  private let words: Words

  public init(
    _ kind: WordKind = .quiet, id: String, action: @escaping () -> Void,
    @ViewBuilder words: () -> Words
  ) {
    self.kind = kind
    self.id = id
    self.action = action
    self.words = words()
  }

  public var body: some View {
    Button(action: action) { words }
      .buttonStyle(WordStyle(kind: kind)).accessibilityIdentifier(id).asDrawn()
  }
}

extension WordButton where Words == Text {
  public init(
    _ title: LocalizedStringKey, _ kind: WordKind = .quiet, id: String,
    action: @escaping () -> Void
  ) {
    self.init(kind, id: id, action: action) { Text(title) }
  }
}

struct WordStyle: ButtonStyle {
  var kind = WordKind.quiet
  var font = Letters.act.medium
  @Environment(\.isBehind) private var isBehind
  @Environment(\.isEnabled) private var isEnabled
  @Environment(\.accessibilityReduceMotion) private var reduceMotion

  func makeBody(configuration: Configuration) -> some View {
    configuration.label.font(font).foregroundStyle(isEnabled || isBehind ? kind.colour : Tint.text2)
      .opacity(configuration.isPressed ? Fade.pressed : 1)
      .animation(Motion.unless(reduceMotion, Motion.press), value: configuration.isPressed)
      .room()
  }
}

/// A row or a card that can be tapped: it only fades a little under the finger.
public struct RowStyle: ButtonStyle {
  @Environment(\.accessibilityReduceMotion) private var reduceMotion
  @Environment(\.targetSide) private var target

  public init() {}

  public func makeBody(configuration: Configuration) -> some View {
    configuration.label.roomIfAsked(target)
      .opacity(configuration.isPressed ? Fade.pressed : 1)
      .animation(Motion.unless(reduceMotion, Motion.press), value: configuration.isPressed)
  }
}

/// A word that offers more than one thing.
public struct WordMenu<Words: View, Items: View>: View {
  private let id: String
  private let items: Items
  private let words: Words

  public init(id: String, @ViewBuilder items: () -> Items, @ViewBuilder words: () -> Words) {
    self.id = id
    self.items = items()
    self.words = words()
  }

  public var body: some View {
    Menu {
      items
    } label: {
      words.font(Letters.act.medium).foregroundStyle(Tint.text2).room()
    }
    .menuIndicator(.hidden).buttonStyle(.plain).accessibilityIdentifier(id).asDrawn()
  }
}

/// A choice that can be changed, as a word that leads on.
public struct ChoiceWord: View {
  private let words: LocalizedStringKey

  public init(_ words: LocalizedStringKey) { self.words = words }

  public var body: some View {
    HStack(spacing: Space.xs) {
      Text(words)
      Image(systemName: "chevron.down").font(Letters.chevron).accessibilityHidden(true)
    }
    .foregroundStyle(Tint.ink)
  }
}

/// The acts at the foot of a card or a block: a word far left, then the words and the pill at the right. At the
/// largest text sizes they stand below each other with the pill on top.
public struct Acts<Far: View, Words: View, Main: View>: View {
  private let far: Far
  private let words: Words
  private let main: Main
  @Environment(\.dynamicTypeSize) private var textSize

  public init(
    @ViewBuilder far: () -> Far = { EmptyView() }, @ViewBuilder words: () -> Words,
    @ViewBuilder main: () -> Main
  ) {
    self.far = far()
    self.words = words()
    self.main = main()
  }

  public var body: some View {
    if textSize.isAccessibilitySize {
      VStack(alignment: .leading, spacing: Space.l) {
        main
        words
        far
      }
      .frame(maxWidth: .infinity, alignment: .leading)
    } else {
      HStack(spacing: Space.l) {
        far
        Spacer(minLength: 0)
        words
        main
      }
    }
  }
}

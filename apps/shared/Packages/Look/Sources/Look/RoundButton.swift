import SwiftUI

/// Where a round button stands.
public enum RoundPlace: Sendable {
  /// Over the content, on glass.
  case glass
  /// In a bar that has a ground of its own.
  case flat
  /// Inside a line, as a symbol only.
  case bare
}

/// One symbol to tap. Its name is for VoiceOver and for the pointer of the Mac.
public struct RoundButton: View {
  private let name: LocalizedStringKey
  private let symbol: String
  private let place: RoundPlace
  private let id: String
  private let action: () -> Void

  public init(
    _ name: LocalizedStringKey, _ symbol: String, place: RoundPlace = .glass, id: String,
    action: @escaping () -> Void
  ) {
    self.name = name
    self.symbol = symbol
    self.place = place
    self.id = id
    self.action = action
  }

  public var body: some View {
    Button(action: action) { RoundLabel(name, symbol, place: place) }
      .buttonStyle(.plain).help(name).accessibilityIdentifier(id)
  }
}

/// The face of a round button, for a menu too.
public struct RoundLabel: View {
  private let name: LocalizedStringKey
  private let symbol: String
  private let place: RoundPlace
  @Environment(\.dynamicTypeSize) private var textSize

  public init(_ name: LocalizedStringKey, _ symbol: String, place: RoundPlace = .glass) {
    self.name = name
    self.symbol = symbol
    self.place = place
  }

  public var body: some View {
    let side = textSize.isAccessibilitySize ? Size.headerLargest : Size.header
    let label = Label(name, systemImage: symbol).labelStyle(.iconOnly)
      .font(Letters.headerSymbol).dynamicTypeSize(...DynamicTypeSize.accessibility1)
      .foregroundStyle(Tint.ink)
      .frame(width: side, height: side)
      .contentShape(.circle)
    if place == .glass { label.floating(.button) } else { label }
  }
}

/// The button in the field of the composer.
public struct ComposerButton: View {
  public enum Act: Sendable { case send, stop }

  private let act: Act
  private let isReady: Bool
  @Environment(\.dynamicTypeSize) private var textSize

  public init(_ act: Act, isReady: Bool = true) {
    self.act = act
    self.isReady = isReady
  }

  public var body: some View {
    let isLarge = textSize.isAccessibilitySize
    let side = isLarge ? Size.fieldButtonLargest : Size.fieldButton
    // The circle is smaller than what a finger hits.
    let touch = isLarge ? Size.fieldLargest : Size.field
    return Circle().fill(isReady ? Tint.ink : Tint.fill)
      .overlay {
        Group {
          switch act {
          case .send: Image(systemName: "arrow.up").font(Letters.fieldSymbol.semibold)
          case .stop:
            RoundedRectangle(cornerRadius: Self.squareCorner)
              .frame(width: Self.square, height: Self.square)
          }
        }
        .dynamicTypeSize(...DynamicTypeSize.xxxLarge)
        .foregroundStyle(isReady ? Tint.onInk : Tint.ink)
      }
      .frame(width: side, height: side)
      .frame(width: touch, height: touch).contentShape(.circle)
      .padding(-(touch - side) / 2)
  }

  private static let square: CGFloat = 13
  private static let squareCorner: CGFloat = 3.5
}

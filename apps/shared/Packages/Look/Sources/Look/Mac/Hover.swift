import SwiftUI
import XinuCompat

/// A row, a pin or a symbol of the Mac: a pale ground under the pointer, a darker one while it is the open one, and the
/// system's focus ring along its own corners.
public struct HoverStyle: ButtonStyle {
  public enum Shape: Sendable {
    case row, pin, round

    var corner: CGFloat {
      switch self {
      case .row: Corner.macRow
      case .pin: Corner.screen
      case .round: Size.header / 2
      }
    }
  }

  private let shape: Shape
  private let isOpen: Bool

  public init(_ shape: Shape, isOpen: Bool = false) {
    self.shape = shape
    self.isOpen = isOpen
  }

  public func makeBody(configuration: Configuration) -> some View {
    Hovered(configuration: configuration, shape: shape, isOpen: isOpen)
  }

  private struct Hovered: View {
    let configuration: Configuration
    let shape: Shape
    let isOpen: Bool
    @State private var isOver = false
    @Environment(\.isEnabled) private var isEnabled
    @Environment(\.isBehind) private var isBehind
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
      let outline = RoundedRectangle(cornerRadius: shape.corner)
      configuration.label
        .background(ground, in: outline)
        .contentShape(outline)
        .focusShape(outline)
        .opacity(
          isEnabled || isBehind ? (configuration.isPressed ? Fade.pressed : 1) : Fade.disabled
        )
        .onHover { isOver = $0 }
        .animation(Motion.unless(reduceMotion), value: isOver)
        .animation(Motion.unless(reduceMotion, Motion.press), value: configuration.isPressed)
    }

    private var ground: Color {
      if isOpen { return Tint.fill }
      guard isOver, isEnabled else { return .clear }
      return shape == .round ? Tint.fill : Tint.fillSoft
    }
  }
}

extension EnvironmentValues {
  /// Something lies over this part of the window. It keeps its look, though none of its buttons does anything.
  @Entry var isBehind = false
}

extension View {
  /// Nothing in here gets a key, and VoiceOver passes over it. The pointer is kept away by what lies over it.
  public func outOfReach(_ isBehind: Bool) -> some View {
    disabled(isBehind).accessibilityHidden(isBehind).environment(\.isBehind, isBehind)
  }
}

/// A round symbol without glass, for a bar that has a ground of its own.
public struct FlatButton: View {
  private let name: LocalizedStringKey
  private let symbol: String
  private let isOpen: Bool
  private let id: String
  private let action: () -> Void

  public init(
    _ name: LocalizedStringKey, _ symbol: String, isOpen: Bool = false, id: String,
    action: @escaping () -> Void
  ) {
    self.name = name
    self.symbol = symbol
    self.isOpen = isOpen
    self.id = id
    self.action = action
  }

  public var body: some View {
    Button(action: action) { RoundLabel(name, symbol, place: .flat) }
      .buttonStyle(HoverStyle(.round, isOpen: isOpen)).help(name)
      .accessibilityAddTraits(isOpen ? .isSelected : [])
      .accessibilityIdentifier(id)
  }
}

extension FocusedValues {
  /// The menu uses the same computer as the header, even while the composer has the keyboard.
  @Entry public var toggleBotComputer: (() -> Void)?
}

/// Opens the bot's computer. It has the bot's colour while that is in view.
public struct ComputerButton: View {
  private let bot: BotFace
  private let isOpen: Bool
  private let action: () -> Void
  @Environment(\.colorScheme) private var scheme
  @Environment(\.colorSchemeContrast) private var contrast

  public init(bot: BotFace, isOpen: Bool, action: @escaping () -> Void) {
    self.bot = bot
    self.isOpen = isOpen
    self.action = action
  }

  public var body: some View {
    let name = LocalizedStringKey("\(bot.name)’s computer")
    Button(action: action) {
      if isOpen {
        Image(systemName: "display").symbolRenderingMode(.monochrome).font(Letters.headerSymbol)
          .foregroundStyle(bot.colour.eyes(scheme, contrast))
          .frame(width: Size.header, height: Size.header)
          .background(bot.colour.body, in: .circle).contentShape(.circle)
      } else {
        RoundLabel(name, "display")
      }
    }
    .buttonStyle(.plain).help(name)
    .accessibilityLabel(Text(name))
    .accessibilityAddTraits(isOpen ? .isSelected : [])
    .accessibilityIdentifier("header.computer")
    .focusedSceneValue(\.toggleBotComputer, action)
  }
}

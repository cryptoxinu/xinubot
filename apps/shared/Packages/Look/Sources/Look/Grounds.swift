import SwiftUI

/// The shapes that content lies on. Each has its colour, corner and shadow here.
public enum Ground: Sendable {
  case card
  /// The words of a bot, and the owner's.
  case bubble, ownerBubble
  /// Behind an icon.
  case tile, tileSmall
  /// A file that goes with a message, and the row of them.
  case attached
  /// Something to write in, or code.
  case field
  /// A line that stands out inside a card or a note.
  case marked
  case warning
  /// Beside the chat of the Mac.
  case panel
  /// Behind the one that is picked of a few that stand side by side.
  case picked

  public var corner: CGFloat {
    switch self {
    case .card: Corner.card
    case .bubble, .ownerBubble: Corner.bubble
    case .tile: Corner.tile
    case .tileSmall: Corner.tileSmall
    case .attached: Corner.face
    case .field, .marked: Corner.screen
    case .warning: Corner.warning
    case .panel: Corner.panel
    case .picked: Corner.shapeCell
    }
  }

  var fill: Color {
    switch self {
    case .card: Tint.raised
    case .bubble, .marked: Tint.bubble
    case .ownerBubble: Tint.ink
    case .tile, .tileSmall, .attached, .field: Tint.fillSoft
    case .warning: Tint.dangerSoft
    case .panel: Tint.side
    case .picked: Tint.fill
    }
  }
}

/// What floats above the content, on the glass of the system. Nothing here has a tint.
public enum Floating: Sendable {
  case button, pill, field

  var glass: Glass {
    switch self {
    case .button, .pill: .regular.interactive()
    case .field: .regular
    }
  }

  var shape: AnyInsettableShape {
    switch self {
    case .button: AnyInsettableShape(.circle)
    case .pill: AnyInsettableShape(.capsule)
    case .field: AnyInsettableShape(.rect(cornerRadius: Size.field / 2))
    }
  }
}

/// One type for the three shapes of the bar.
struct AnyInsettableShape: InsettableShape {
  private let inset: @Sendable (CGFloat, CGRect) -> Path
  private var amount: CGFloat = 0

  init(_ shape: some InsettableShape & Sendable) {
    inset = { shape.inset(by: $0).path(in: $1) }
  }

  func path(in rect: CGRect) -> Path { inset(amount, rect) }

  func inset(by more: CGFloat) -> AnyInsettableShape {
    var copy = self
    copy.amount += more
    return copy
  }
}

extension EnvironmentValues {
  /// Glass drawn as a solid shape: for pictures taken by tests, which have no window behind them.
  @Entry public var glassIsSolid = false
}

private struct FloatingLook: ViewModifier {
  let kind: Floating
  @Environment(\.glassIsSolid) private var isSolid
  @Environment(\.accessibilityReduceTransparency) private var reduceTransparency
  @Environment(\.colorSchemeContrast) private var contrast

  func body(content: Content) -> some View {
    if isSolid || reduceTransparency || contrast == .increased {
      content.lifted(.float, in: kind.shape)
        .overlay {
          if contrast == .increased {
            kind.shape.strokeBorder(
              Tint.hairline, style: StrokeStyle(lineWidth: Size.line * 2, lineJoin: .round))
          }
        }
    } else {
      content.glassEffect(kind.glass, in: kind.shape)
    }
  }
}

extension View {
  @ViewBuilder public func ground(_ ground: Ground) -> some View {
    let shape = RoundedRectangle(cornerRadius: ground.corner)
    if ground == .card { lifted(.card, in: shape) } else { background(ground.fill, in: shape) }
  }

  /// Nothing inside reaches over the edge of the shape.
  public func clipped(to ground: Ground) -> some View {
    clipShape(.rect(cornerRadius: ground.corner))
  }

  public func floating(_ kind: Floating) -> some View { modifier(FloatingLook(kind: kind)) }

  /// A line around what floats, while a file is held over it.
  public func outlined(_ kind: Floating, _ isOutlined: Bool) -> some View {
    overlay {
      if isOutlined {
        kind.shape.strokeBorder(
          Tint.ink, style: StrokeStyle(lineWidth: Space.hair, lineJoin: .round))
      }
    }
  }

  /// A field to write in, inside a card or a sheet.
  public func entryLook() -> some View {
    takesClicks(across: Space.card, down: Space.m)
      .textFieldStyle(.plain).padding(.horizontal, Space.card).padding(.vertical, Space.m)
      .ground(.field)
  }

  /// The system draws the button that pastes, and lets only these three be chosen.
  public func pasteLook() -> some View {
    buttonBorderShape(.capsule).tint(Tint.ink).controlSize(.large)
  }

  /// Every sheet of the app: its grabber, its corners and its ground, and in a try-out its band.
  public func sheetLook() -> some View {
    modifier(TryOutSheet())
      .presentationDragIndicator(.visible).presentationCornerRadius(Corner.sheet)
      .presentationBackground(Tint.raised)
  }
}

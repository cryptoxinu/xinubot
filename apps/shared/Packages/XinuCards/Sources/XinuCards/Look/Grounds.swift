import SwiftUI

/// The filled and outlined shapes that content lies on. Each has its colour, corner and line here.
public enum Ground: Sendable {
  /// Something to write in, or code.
  case well
  case card
  /// A thing of its own in a talk that is no card: a file, an offer.
  case block
  /// The owner's words.
  case bubble
  /// A sentence of the app above the content.
  case notice
  /// What another bot said.
  case aside
  /// The signing sheet: a panel, and the exact content that gets signed.
  case paper, signed

  public var corner: CGFloat {
    switch self {
    case .well, .notice, .aside, .paper, .signed: Corner.small
    case .block, .bubble: Corner.bubble
    case .card: Corner.card
    }
  }

  var fill: Color {
    switch self {
    case .well: Tint.well
    case .card, .block, .notice: Tint.card
    case .bubble: Tint.bubble
    case .aside: .clear
    case .paper, .signed: Tint.sealPaper
    }
  }

  var line: (colour: Color, width: CGFloat)? {
    switch self {
    case .notice, .aside: (Tint.hairline, Size.line)
    case .signed: (Tint.seal, Space.hair)
    default: nil
    }
  }
}

/// What floats above the content, with the glass of the system.
public enum Floating: Sendable {
  case button, pill, title, field, panel

  var glass: Glass {
    switch self {
    case .button, .pill: .regular.interactive()
    case .title, .field, .panel: .regular
    }
  }

  var shape: AnyShape {
    switch self {
    case .button: AnyShape(.circle)
    case .pill, .title: AnyShape(.capsule)
    case .field: AnyShape(.rect(cornerRadius: Size.touch / 2))
    case .panel: AnyShape(.rect(cornerRadius: Corner.card))
    }
  }
}

extension View {
  public func ground(_ ground: Ground) -> some View {
    let shape = RoundedRectangle(cornerRadius: ground.corner)
    return background(ground.fill, in: shape)
      .overlay {
        if let line = ground.line { shape.strokeBorder(line.colour, lineWidth: line.width) }
      }
  }

  /// Nothing inside reaches over the edge of the shape.
  public func clipped(to ground: Ground) -> some View {
    clipShape(.rect(cornerRadius: ground.corner))
  }

  public func floating(_ kind: Floating) -> some View { glassEffect(kind.glass, in: kind.shape) }

  /// A field to write in, inside a card.
  public func entryLook() -> some View {
    textFieldStyle(.plain).padding(Space.m).ground(.well)
  }

  /// Every sheet but the signing sheet, which has a look of its own.
  public func sheetLook() -> some View {
    tint(Tint.accent).presentationDragIndicator(.visible)
  }
}

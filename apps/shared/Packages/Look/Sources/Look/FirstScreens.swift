import SwiftUI

/// The bots that look on from the edges of the first screen. Their places are those of a phone of 393 by 852, and they
/// move with the size of the real one.
public struct Crowd: View {
  public init() {}

  public var body: some View {
    GeometryReader { room in
      ForEach(Self.places, id: \.shape) { place in
        Avatar(
          BotFace(slug: "", name: "", shape: place.shape, colour: place.colour),
          state: place.state, size: place.size
        )
        .position(
          x: place.middle.x * room.size.width / Self.phone.width,
          y: place.middle.y * room.size.height / Self.phone.height)
      }
    }
    .ignoresSafeArea()
    .accessibilityHidden(true)
  }

  private struct Place {
    let shape: AvatarShape
    let colour: AvatarColour
    let state: AvatarState
    let size: CGFloat
    let middle: CGPoint
  }

  private static let phone = CGSize(width: 393, height: 852)
  private static let places = [
    Place(
      shape: .hex, colour: .leaf, state: .idle, size: 92, middle: CGPoint(x: 84, y: 192)),
    Place(
      shape: .spark, colour: .tangerine, state: .heard, size: 104, middle: CGPoint(x: 311, y: 258)),
    Place(
      shape: .egg, colour: .tomato, state: .idle, size: 112, middle: CGPoint(x: 34, y: 658)),
    Place(
      shape: .puff, colour: .sky, state: .waiting, size: 118, middle: CGPoint(x: 364, y: 719)),
    Place(shape: .dome, colour: .pink, state: .idle, size: 104, middle: CGPoint(x: 202, y: 842)),
  ]
}

/// A page whose words begin at a fixed part of its height, as on the first screens. At the largest text sizes they
/// simply begin at the top and scroll.
public struct FirstPlace: Layout {
  private let part: CGFloat

  /// `part` is the distance of the words from the top edge of the screen, in points of a phone 852 high.
  public init(from top: CGFloat) { part = top / Self.high }

  private static let high: CGFloat = 852
  public static let welcome = FirstPlace(from: 372)
  public static let number = FirstPlace(from: 241)
  public static let hint = FirstPlace(from: 560)

  public func sizeThatFits(
    proposal: ProposedViewSize, subviews: Subviews, cache: inout ()
  ) -> CGSize {
    let width = proposal.width ?? 0
    let words = subviews.reduce(0) {
      $0 + $1.sizeThatFits(ProposedViewSize(width: width, height: nil)).height
    }
    return CGSize(width: width, height: max(words, proposal.height ?? words))
  }

  public func placeSubviews(
    in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()
  ) {
    let offer = ProposedViewSize(width: bounds.width, height: nil)
    let words = subviews.reduce(0) { $0 + $1.sizeThatFits(offer).height }
    var y = bounds.minY + min(bounds.height * part, max(0, bounds.height - words))
    for view in subviews {
      view.place(at: CGPoint(x: bounds.minX, y: y), proposal: offer)
      y += view.sizeThatFits(offer).height
    }
  }
}

/// The places of rows that are on their way. They stand still, and a list that comes at once never shows them.
public struct ComingRows: View {
  private let words: LocalizedStringKey
  @State private var isLate = false

  /// `words` are for a listener.
  public init(_ words: LocalizedStringKey) { self.words = words }

  public var body: some View {
    VStack(spacing: 0) {
      ForEach(Self.names, id: \.self) { name in
        HStack(spacing: Space.card) {
          Circle().frame(width: Size.Avatar.row, height: Size.Avatar.row)
          VStack(alignment: .leading, spacing: Space.ten) {
            Capsule().frame(width: name, height: Self.letters)
            Capsule().frame(width: name * Self.longer, height: Self.letters)
          }
          Spacer(minLength: 0)
        }
        .padding(.horizontal, Space.page).frame(minHeight: Size.rosterRow)
      }
    }
    .foregroundStyle(Tint.fillSoft)
    .opacity(isLate ? 1 : 0)
    .task {
      try? await Task.sleep(for: Self.patience)
      if !Task.isCancelled { withAnimation(Motion.settle) { isLate = true } }
    }
    .accessibilityElement(children: .ignore).accessibilityAddTraits(.words)
    .accessibilityLabel(Text(words))
    .accessibilityIdentifier("coming")
  }

  private static let names: [CGFloat] = [72, 104, 88, 64]
  private static let letters: CGFloat = 12
  private static let longer: CGFloat = 1.9
  private static let patience: Duration = .milliseconds(400)
}

/// The dark around the square in which the camera looks for the code.
public struct Viewfinder: View {
  public init() {}

  public var body: some View {
    GeometryReader { room in
      let middle = CGPoint(x: room.size.width / 2, y: room.size.height * Self.height)
      let frame = CGRect(
        x: middle.x - Self.side / 2, y: middle.y - Self.side / 2, width: Self.side,
        height: Self.side)
      Path {
        $0.addRect(CGRect(origin: .zero, size: room.size))
        $0.addPath(Self.window.path(in: frame))
      }
      .fill(.black.opacity(Self.shade), style: FillStyle(eoFill: true))
      Self.window.trim(from: 0, to: 1).stroke(
        Tint.onCamera, style: StrokeStyle(lineWidth: Self.stroke, lineCap: .round)
      )
      .frame(width: Self.side, height: Self.side)
      .mask { Corners(length: Self.arm).fill(.black).padding(-Self.stroke) }
      .position(middle)
    }
    .ignoresSafeArea()
    .allowsHitTesting(false).accessibilityHidden(true)
  }

  private struct Corners: Shape {
    let length: CGFloat

    func path(in rect: CGRect) -> Path {
      var path = Path()
      for x in [rect.minX, rect.maxX - length] {
        for y in [rect.minY, rect.maxY - length] {
          path.addRect(CGRect(x: x, y: y, width: length, height: length))
        }
      }
      return path
    }
  }

  private static let window = RoundedRectangle(cornerRadius: 36, style: .circular)
  private static let side: CGFloat = 261
  private static let height: CGFloat = 380.5 / 852
  private static let arm: CGFloat = 60
  private static let stroke: CGFloat = 4
  static let shade = 0.45
}

extension View {
  /// Words over the picture of the camera. They are read also over a white page in the sun.
  public func overCamera() -> some View {
    padding(.horizontal, Space.l).padding(.vertical, Space.m)
      .background(Tint.cameraBlock, in: .rect(cornerRadius: Corner.card))
  }
}

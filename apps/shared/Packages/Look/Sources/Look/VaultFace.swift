import SwiftUI
import XinuCompat

/// The face of a thing in the vault, drawn on a grid of 44 so it is known before its name is read.
public struct VaultFace: View {
  public enum Kind: Sendable, Equatable {
    /// A login: the first letter of its name on the site's own colour, as 0xRRGGBB.
    case letter(Character, UInt32)
    case card, paper, code, form

    /// A login whose site has sent no icon: the letter that its name starts with, as in the row beside it, on the ground
    /// that the site has everywhere.
    public static func login(_ name: String, site: String?) -> Kind {
      .letter(
        name.first { $0.isLetter || $0.isNumber } ?? "?", SiteIcon.rgb(site ?? name))
    }
  }

  public enum Place: Sendable {
    case small, row, page

    var side: CGFloat {
      switch self {
      case .small: 32
      case .row: 44
      case .page: 72
      }
    }
    var corner: CGFloat {
      switch self {
      case .small: Corner.tileSmall
      case .row: Corner.face
      case .page: Corner.pinned
      }
    }
    var letter: Font {
      switch self {
      case .small: Letters.faceLetterSmall
      case .row: Letters.faceLetter
      case .page: Letters.faceLetterPage
      }
    }
  }

  private let kind: Kind
  private let place: Place

  public init(_ kind: Kind, _ place: Place = .row) {
    self.kind = kind
    self.place = place
  }

  /// A service that is connected or could be: its first letter, on a ground that its name picks. White has 4.5 to 1 on
  /// each of them.
  public init(service name: String) {
    let sum = name.unicodeScalars.reduce(UInt32(7)) { ($0 &* 31) &+ $1.value }
    self.init(.letter(name.first ?? "?", Self.grounds[Int(sum) % Self.grounds.count]))
  }

  private static let grounds: [UInt32] = [
    0x337354, 0x8A4D2B, 0x2B669E, 0x9E2E4D, 0x545C6B, 0x735C1A,
  ]

  public var body: some View {
    let side = Compat.grown(place.side)
    face
      .frame(width: side, height: side)
      .clipShape(.rect(cornerRadius: hasGround ? place.corner : 0))
      .accessibilityHidden(true)
  }

  private var hasGround: Bool {
    switch kind {
    case .letter, .code: true
    case .card, .paper, .form: false
    }
  }

  @ViewBuilder private var face: some View {
    switch kind {
    case .letter(let letter, let ground):
      Text(verbatim: String(letter).uppercased())
        .font(place.letter).dynamicTypeSize(.large)
        .foregroundStyle(Color.white)
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .background(Color(rgb: ground))
    case .card: drawing(Self.card)
    case .paper: drawing(Self.paper)
    case .code: drawing(Self.code)
    case .form: drawing(Self.form)
    }
  }

  private func drawing(_ draw: @escaping @Sendable (inout GraphicsContext) -> Void) -> some View {
    Canvas { context, size in
      context.scaleBy(x: size.width / 44, y: size.height / 44)
      draw(&context)
    }
  }

  nonisolated private static func bar(
    _ x: CGFloat, _ y: CGFloat, _ width: CGFloat, _ height: CGFloat, _ corner: CGFloat
  ) -> Path {
    Path(roundedRect: CGRect(x: x, y: y, width: width, height: height), cornerRadius: corner)
  }

  nonisolated private static func card(_ context: inout GraphicsContext) {
    context.fill(
      bar(1, 7.5, 42, 29, 5.5),
      with: .linearGradient(
        Gradient(colors: CardFace.colours), startPoint: CGPoint(x: 1, y: 7.5),
        endPoint: CGPoint(x: 43, y: 36.5)))
    context.fill(bar(6, 14, 8.5, 6.5, 1.6), with: .color(CardFace.chip))
    context.fill(bar(6, 28, 17, 2.6, 1.3), with: .color(.white.opacity(0.8)))
    context.fill(bar(31, 28, 7, 2.6, 1.3), with: .color(.white.opacity(0.55)))
  }

  nonisolated private static func paper(_ context: inout GraphicsContext) {
    let gold = GraphicsContext.Shading.color(Color(rgb: 0xE7C77A))
    context.fill(bar(7.5, 1.5, 29, 41, 4.5), with: .color(Color(rgb: 0x7B2233)))
    context.stroke(
      Path(ellipseIn: CGRect(x: 15.5, y: 11.5, width: 13, height: 13)), with: gold, lineWidth: 1.5)
    var globe = Path()
    globe.move(to: CGPoint(x: 15.5, y: 18))
    globe.addLine(to: CGPoint(x: 28.5, y: 18))
    for side in [-3.0, 3.0] {
      globe.move(to: CGPoint(x: 22, y: 11.5))
      globe.addCurve(
        to: CGPoint(x: 22, y: 24.5), control1: CGPoint(x: 22 + side, y: 15),
        control2: CGPoint(x: 22 + side, y: 21))
    }
    context.stroke(globe, with: gold, lineWidth: 1.1)
    context.fill(bar(14, 31, 16, 2.2, 1.1), with: gold)
    context.fill(bar(17, 35.5, 10, 2, 1), with: .color(Color(rgb: 0xE7C77A).opacity(0.7)))
  }

  nonisolated private static func code(_ context: inout GraphicsContext) {
    context.fill(
      Path(CGRect(x: 0, y: 0, width: 44, height: 44)), with: .color(Color(rgb: 0x4B5563)))
    for y in [14.0, 22, 30] {
      for x in [14.0, 22, 30] {
        context.fill(
          Path(ellipseIn: CGRect(x: x - 2.3, y: y - 2.3, width: 4.6, height: 4.6)),
          with: .color(.white))
      }
    }
  }

  nonisolated private static func form(_ context: inout GraphicsContext) {
    let sheet = bar(8, 3, 28, 38, 4)
    context.fill(sheet, with: .color(Color(rgb: 0xF4F4F2)))
    context.stroke(sheet, with: .color(Color(rgb: 0x1C1C1C).opacity(0.25)), lineWidth: 1)
    var lines = Path()
    for (y, end) in [(12.0, 31.0), (18, 31), (24, 24)] {
      lines.move(to: CGPoint(x: 13, y: y))
      lines.addLine(to: CGPoint(x: end, y: y))
    }
    context.stroke(
      lines, with: .color(Color(rgb: 0x9A9A9A)),
      style: StrokeStyle(lineWidth: 1.8, lineCap: .round))
    context.fill(bar(13, 29.5, 7, 7, 2), with: .color(Color(rgb: 0x1C1C1C)))
    var check = Path()
    check.move(to: CGPoint(x: 14.8, y: 33))
    check.addLine(to: CGPoint(x: 16.3, y: 34.5))
    check.addLine(to: CGPoint(x: 18.8, y: 31.7))
    context.stroke(
      check, with: .color(.white),
      style: StrokeStyle(lineWidth: 1.2, lineCap: .round, lineJoin: .round))
  }
}

/// A payment card as it lies on the page of a vault item.
public struct CardFace: View {
  private let name: String
  private let ending: String
  private let until: String
  private let isSmall: Bool

  /// The small one stands beside a list on the Mac.
  public init(name: String, ending: String, until: String, isSmall: Bool = false) {
    self.name = name
    self.ending = ending
    self.until = until
    self.isSmall = isSmall
  }

  nonisolated static let colours = [Color(rgb: 0x22355F), Color(rgb: 0x4A6FC0)]
  nonisolated static let chip = Color(rgb: 0xECC96E)

  public var body: some View {
    let shape = RoundedRectangle(cornerRadius: Compat.grown(16))
    VStack(alignment: .leading) {
      Text(verbatim: name).font(.system(size: Compat.grown(16), weight: .semibold))
      Spacer(minLength: 0)
      RoundedRectangle(cornerRadius: Compat.grown(6)).fill(Self.chip)
        .frame(width: Compat.grown(36), height: Compat.grown(26))
      Spacer(minLength: 0)
      HStack(alignment: .firstTextBaseline) {
        Text(verbatim: "•••• " + ending).font(
          .system(size: Compat.grown(17), weight: .medium, design: .monospaced)
        )
        .tracking(0.5)
        Spacer(minLength: 0)
        Text(verbatim: until).font(.system(size: Compat.grown(13))).opacity(0.85)
      }
    }
    .dynamicTypeSize(.large)
    .foregroundStyle(Color.white)
    .padding(.horizontal, Compat.grown(18)).padding(.vertical, Compat.grown(14))
    .frame(
      width: Compat.grown(isSmall ? 210 : 236), height: Compat.grown(isSmall ? 132 : 149)
    )
    .background(
      LinearGradient(colors: Self.colours, startPoint: .topLeading, endPoint: .bottomTrailing),
      in: shape
    )
    .background {
      shape.inset(by: Compat.grown(7)).fill(.black).shadow(
        color: .black.opacity(0.5), radius: 14, y: 14)
    }
    .accessibilityElement(children: .combine)
  }
}

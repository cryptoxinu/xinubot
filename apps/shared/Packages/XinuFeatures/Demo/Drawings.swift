#if DEBUG
  import SwiftUI

  /// Invented pages on a bot's computer, drawn on a grid of 320 by 200. The real app shows the live picture of the host.
  struct DrawnScreen: View {
    enum Page { case book, checkout }
    enum Hour { case day, dusk }

    let page: Page
    var hour = Hour.day
    var cursor: CGPoint?

    var body: some View {
      Canvas { context, size in
        let scale = max(size.width / 320, size.height / 200)
        context.scaleBy(x: scale, y: scale)
        wall(&context)
        context.translateBy(x: 53, y: 33)
        window(&context)
        switch page {
        case .book: book(&context)
        case .checkout: checkout(&context)
        }
        if let cursor { pointer(&context, cursor) }
      }
      .lineHeight(nil).accessibilityHidden(true)
    }

    private static let ink = Color(red: 0.11, green: 0.11, blue: 0.11)

    private func wall(_ context: inout GraphicsContext) {
      let colours: [Color] =
        hour == .day
        ? [Color(red: 0.55, green: 0.78, blue: 1), Color(red: 0.91, green: 0.96, blue: 1)]
        : [Color(red: 0.17, green: 0.29, blue: 0.56), Color(red: 0.95, green: 0.64, blue: 0.41)]
      context.fill(
        Path(CGRect(x: 0, y: 0, width: 320, height: 200)),
        with: .linearGradient(
          Gradient(colors: colours), startPoint: .zero, endPoint: CGPoint(x: 96, y: 200)))
      context.fill(
        Path(ellipseIn: CGRect(x: 202, y: -14, width: 120, height: 120)),
        with: .color(.white.opacity(0.1)))
      context.fill(
        Path(ellipseIn: CGRect(x: -50, y: 100, width: 180, height: 180)),
        with: .color(.white.opacity(0.07)))
    }

    private func box(
      _ context: inout GraphicsContext, _ rect: CGRect, _ corner: CGFloat, _ colour: Color
    ) {
      context.fill(Path(roundedRect: rect, cornerRadius: corner), with: .color(colour))
    }

    private func text(
      _ context: inout GraphicsContext, _ words: String, _ x: CGFloat, _ y: CGFloat,
      _ size: CGFloat, _ weight: Font.Weight = .regular, _ colour: Color = Self.ink,
      _ anchor: UnitPoint = .bottomLeading
    ) {
      // The drawing gives the line that letters stand on, a little above the foot of the text.
      context.draw(
        Text(verbatim: words).font(.system(size: size, weight: weight)).foregroundStyle(colour),
        at: CGPoint(x: x, y: y + size * 0.24), anchor: anchor)
    }

    private func window(_ context: inout GraphicsContext) {
      box(&context, CGRect(x: 0, y: 0, width: 214, height: 138), 7, .white)
      let lights = [
        Color(red: 1, green: 0.37, blue: 0.34), Color(red: 1, green: 0.74, blue: 0.18),
        Color(red: 0.16, green: 0.78, blue: 0.25),
      ]
      for (index, light) in lights.enumerated() {
        context.fill(
          Path(ellipseIn: CGRect(x: 6.8 + 7 * Double(index), y: 5.8, width: 4.4, height: 4.4)),
          with: .color(light))
      }
      box(&context, CGRect(x: 61, y: 4, width: 92, height: 8), 4, Color(white: 0.93))
      text(
        &context, page == .book ? "trattoria.example" : "shop.example/checkout", 107, 10.2, 5,
        .regular, Color(white: 0.4), .bottom)
      box(&context, CGRect(x: 0, y: 15.75, width: 214, height: 0.5), 0, Color(white: 0.93))
    }

    private func book(_ context: inout GraphicsContext) {
      text(&context, "Trattoria Example", 14, 34, 9, .bold)
      text(&context, "Friday 9 January · 4 people", 14, 45, 5.5, .regular, Color(white: 0.47))
      for (index, slot) in ["18:30", "19:00", "19:30", "20:00", "20:30", "21:00"].enumerated() {
        let (x, y) = (14 + CGFloat(index % 3) * 64, 56 + CGFloat(index / 3) * 24)
        let isPicked = index == 1
        box(
          &context, CGRect(x: x, y: y, width: 58, height: 18), 9,
          isPicked ? Self.ink : Color(white: 0.945))
        text(
          &context, slot, x + 29, y + 12, 6.5, .medium,
          isPicked ? .white : index == 3 ? Color(white: 0.73) : Self.ink, .bottom)
      }
      box(
        &context, CGRect(x: 14, y: 110, width: 186, height: 18), 9,
        Color(red: 0.89, green: 0.34, blue: 0.23))
      text(&context, "Reserve", 107, 122, 6.5, .semibold, .white, .bottom)
    }

    private func checkout(_ context: inout GraphicsContext) {
      text(&context, "Your basket", 14, 34, 9, .bold)
      let lines = [
        ("Oat milk, 1 l × 2", "5.80"), ("Coffee filters", "3.10"), ("Dish soap refill", "6.50"),
        ("Delivery", "3.00"),
      ]
      for (index, line) in lines.enumerated() {
        let y = 50 + CGFloat(index) * 13
        text(&context, line.0, 14, y, 6, .regular, Color(white: 0.2))
        text(&context, line.1, 200, y, 6, .regular, Color(white: 0.2), .bottomTrailing)
      }
      box(&context, CGRect(x: 14, y: 96, width: 186, height: 0.7), 0, Color(white: 0.9))
      text(&context, "Total", 14, 107, 7, .bold)
      text(&context, "18.40 EUR", 200, 107, 7, .bold, Self.ink, .bottomTrailing)
      box(
        &context, CGRect(x: 14, y: 114, width: 186, height: 16), 8,
        Color(red: 0.12, green: 0.45, blue: 0.75))
      text(&context, "Pay now", 107, 125, 6.2, .semibold, .white, .bottom)
    }

    private func pointer(_ context: inout GraphicsContext, _ at: CGPoint) {
      var arrow = Path()
      arrow.move(to: CGPoint(x: 0, y: 0))
      for point in [(5.8, 4.7), (3.3, 5), (4.7, 7.8), (3.6, 8.4), (2.1, 5.6), (0, 7.3)] {
        arrow.addLine(to: CGPoint(x: point.0, y: point.1))
      }
      arrow.closeSubpath()
      let placed = arrow.offsetBy(dx: at.x - 53, dy: at.y - 33)
      context.fill(placed, with: .color(Self.ink))
      context.stroke(placed, with: .color(.white), lineWidth: 0.7)
    }
  }
#endif

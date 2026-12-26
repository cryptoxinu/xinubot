import Look
import SwiftUI
import XinuCompat

/// The app's own mark: a rosette of eight lobes with a check in it. It stands beside "Xinu Bot" on the signing sheet and
/// beside "Needs you" on the card that points to one, and nowhere else.
public struct SealMark: View {
  @ScaledMetric(relativeTo: .footnote) private var side = Compat.grown(17)

  public init() {}

  public var body: some View {
    Rosette().fill(SealTint.seal)
      .overlay {
        Check().stroke(
          SealTint.onSeal,
          style: StrokeStyle(lineWidth: 2 * side / 24, lineCap: .round, lineJoin: .round))
      }
      .frame(width: side, height: side)
      .accessibilityHidden(true)
  }

  /// Both are drawn on a grid of 24.
  private struct Rosette: Shape {
    func path(in rect: CGRect) -> Path {
      var path = Path()
      func circle(_ x: CGFloat, _ y: CGFloat, _ radius: CGFloat) {
        path.addEllipse(
          in: CGRect(x: x - radius, y: y - radius, width: radius * 2, height: radius * 2))
      }
      circle(12, 12, 8.7)
      for lobe in 0..<8 {
        let angle = (22.5 + 45 * Double(lobe)) * .pi / 180
        circle(12 + 8.1 * cos(angle), 12 + 8.1 * sin(angle), 3.5)
      }
      return path.applying(CGAffineTransform(scaleX: rect.width / 24, y: rect.height / 24))
    }
  }

  private struct Check: Shape {
    func path(in rect: CGRect) -> Path {
      var path = Path()
      path.move(to: CGPoint(x: 7.8, y: 12.3))
      path.addLine(to: CGPoint(x: 10.7, y: 15.2))
      path.addLine(to: CGPoint(x: 16.2, y: 9.2))
      return path.applying(CGAffineTransform(scaleX: rect.width / 24, y: rect.height / 24))
    }
  }
}

/// The mark with its words, and at the other end the time that is left.
public struct SealHead: View {
  private let words: LocalizedStringKey
  private let time: String?

  public init(_ words: LocalizedStringKey, time: String? = nil) {
    self.words = words
    self.time = time
  }

  public var body: some View {
    // Large letters put the time below the words, so that neither breaks.
    ViewThatFits(in: .horizontal) {
      HStack(spacing: Space.paragraph) {
        mark
        Spacer(minLength: Space.s)
        left
      }
      VStack(alignment: .leading, spacing: Space.hair) {
        HStack(spacing: Space.paragraph) { mark }
        left
      }
      .frame(maxWidth: .infinity, alignment: .leading)
    }
    .accessibilityElement(children: .combine)
  }

  @ViewBuilder private var mark: some View {
    SealMark()
    Text(words).font(Letters.small.semibold).foregroundStyle(SealTint.seal)
  }

  @ViewBuilder private var left: some View {
    if let time {
      Text(verbatim: time).font(Letters.small).monospacedDigit().foregroundStyle(Tint.text2)
    }
  }
}

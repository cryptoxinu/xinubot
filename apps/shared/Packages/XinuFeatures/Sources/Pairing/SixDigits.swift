import Look
import SwiftUI

/// The number that two screens show at once.
struct SixDigits: View {
  let digits: String
  let id: String

  init(_ digits: String, id: String) {
    (self.digits, self.id) = (digits, id)
  }

  var body: some View {
    Text(verbatim: "\(digits.prefix(3)) \(digits.dropFirst(3))")
      .font(Letters.digits).tracking(Tracking.digits).foregroundStyle(Tint.ink)
      .lineLimit(1).minimumScaleFactor(Fade.shrink)
      .accessibilityLabel(digits.map(String.init).joined(separator: " "))
      .accessibilityIdentifier(id)
  }
}

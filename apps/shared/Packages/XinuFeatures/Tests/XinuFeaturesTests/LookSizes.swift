import Look
import SwiftUI

/// The sizes of letters in which a page has a reference picture. Text on the Mac has one size.
enum LookSizes {
  static let all: [DynamicTypeSize] =
    Size.target == Size.touch ? [.large, .accessibility5] : [.large]

  static func name(_ name: String, _ size: DynamicTypeSize) -> String {
    "\(name)-\(size == .large ? "usual" : "largest")"
  }
}

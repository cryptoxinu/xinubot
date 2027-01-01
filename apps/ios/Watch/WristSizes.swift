import SwiftUI

/// The few sizes of the app on the wrist. `Look` does not run on a Watch.
enum WristSize {
  static let lines: CGFloat = 2
  static let notice: CGFloat = 6
  static let parts: CGFloat = 8
  /// Around the words of the owner.
  static let beside: CGFloat = 8
  static let above: CGFloat = 5
  static let corner: CGFloat = 10
  /// Words that are not on the Mac yet.
  static let waiting = 0.6
  static let ground = 0.3
}

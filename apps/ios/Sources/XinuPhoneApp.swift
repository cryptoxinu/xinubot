import SwiftUI
import XinuProtocol

/// An empty shell. Lane L09a gives it its screens.
@main
struct XinuPhoneApp: App {
  static let title = "Xinu Bot"

  var body: some Scene {
    WindowGroup { Text(Self.title) }
  }
}

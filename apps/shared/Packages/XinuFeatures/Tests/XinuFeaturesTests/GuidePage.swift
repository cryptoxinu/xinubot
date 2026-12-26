import SwiftUI
import XinuCards

/// The page that the recipe in docs/MAINTAIN.md adds. `daemon/test/guide` puts this file among the pages of a copy.
enum DaysSurface: Surface {
  static let id = "days"
  static func screen(_ parameters: [String: String], _ context: SurfaceContext) -> some View {
    Text("61 days")
  }
}

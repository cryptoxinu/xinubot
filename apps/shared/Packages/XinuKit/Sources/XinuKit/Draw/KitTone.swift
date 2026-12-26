import Look
import SwiftUI

/// The bot's colour as a style, for a mark that has no words on it.
enum KitTone {
  static let full = BotTone()
}

struct BotTone: ShapeStyle {
  func resolve(in environment: EnvironmentValues) -> some ShapeStyle {
    BotTint(environment.kitBot.colour).full
  }
}

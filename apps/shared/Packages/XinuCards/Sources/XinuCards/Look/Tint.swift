import SwiftUI
import XinuCompat

/// White canvas, black ink. The one strong colour on a screen is the avatar of a bot.
public enum Tint {
  static let inkLight: UInt32 = 0x1C1C1C
  static let inkDark: UInt32 = 0xF5F5F5

  /// How much of the ink is seen: in light, in dark, and in both when the owner asked for more contrast.
  struct Part {
    let light: Double
    let dark: Double
    var strong: Double?

    static let text2 = Part(light: 0.66, dark: 0.64, strong: 0.78)
    static let faint = Part(light: 0.36, dark: 0.34)
    static let bubble = Part(light: 0.06, dark: 0.10)
    static let fill = Part(light: 0.08, dark: 0.12)
    static let fillSoft = Part(light: 0.045, dark: 0.07)
    static let hairline = Part(light: 0.12, dark: 0.15, strong: 0.30)
    static let asleep = Part(light: 0.20, dark: 0.22)
  }

  /// A colour with one value for each mode.
  struct Pair {
    let light: UInt32
    let dark: UInt32

    static let canvas = Pair(light: 0xFFFFFF, dark: 0x101010)
    static let side = Pair(light: 0xF5F5F5, dark: 0x181818)
    static let raised = Pair(light: 0xFFFFFF, dark: 0x1F1F1F)
    static let ink = Pair(light: inkLight, dark: inkDark)
    static let danger = Pair(light: 0xC8242F, dark: 0xFF6B6B)
    static let seal = Pair(light: sealLight, dark: sealDark)
  }

  static let dangerSoftPart = (light: 0.09, dark: 0.13)

  private static func ink(_ part: Part) -> Color {
    Compat.colour(
      light: inkLight, dark: inkDark, opacity: (part.light, part.dark),
      contrast: part.strong.map { ($0, $0) })
  }

  private static func plain(_ pair: Pair) -> Color {
    Compat.colour(light: pair.light, dark: pair.dark)
  }

  /// Behind everything.
  public static let canvas = plain(.canvas)
  /// The Mac's sidebar, and a panel beside the chat.
  public static let side = plain(.side)
  /// Cards, sheets and menus.
  public static let raised = plain(.raised)

  public static let ink = plain(.ink)
  public static let onInk = Compat.colour(light: 0xFFFFFF, dark: inkLight)
  /// The only other colour of text.
  public static let text2 = ink(.text2)
  /// Never text: chevrons, grabbers, empty rings.
  public static let faint = ink(.faint)
  /// The bot's bubble, a marked line.
  public static let bubble = ink(.bubble)
  /// Pale pills, a selected row.
  public static let fill = ink(.fill)
  /// Search, icon tiles, hover.
  public static let fillSoft = ink(.fillSoft)
  public static let hairline = ink(.hairline)
  public static let asleep = ink(.asleep)

  /// A stopped act, "Stop", "Forget".
  public static let danger = plain(.danger)
  public static let dangerSoft = Compat.colour(
    light: Pair.danger.light, dark: Pair.danger.dark, opacity: dangerSoftPart)
  public static let onDanger = Compat.colour(light: 0xFFFFFF, dark: inkLight)
  /// Only inside drawings of a page.
  public static let good = Compat.colour(light: 0x00854A, dark: 0x3DDC97)

  /// Behind a sheet.
  public static let scrim = Compat.colour(light: 0x000000, dark: 0x000000, opacity: (0.38, 0.6))
  /// The first page of a document stays light in the dark, and so does what is written on it.
  public static let paper = Compat.colour(light: 0xF4F4F2, dark: 0xF4F4F2)
  public static let onPaper = Compat.colour(light: inkLight, dark: inkLight)
  static let paperLine = Compat.colour(light: inkLight, dark: inkLight, opacity: (0.12, 0.12))
  /// Where the picture of the camera will be, and the blocks that lie on it.
  public static let camera = Color.black
  public static let onCamera = Color.white
  /// The second line over the camera.
  public static let onCameraLine = Color.white.opacity(0.7)
  public static let cameraBlock = Compat.colour(
    light: 0x28282C, dark: 0x28282C, opacity: (0.62, 0.62))
  static let eye = Color.white
  static let darkEye = Compat.colour(light: inkLight, dark: inkLight)
  /// The chip of a saved secret in the owner's bubble.
  static let chip = Compat.colour(light: 0xFFFFFF, dark: inkLight, opacity: (0.17, 0.12))

  /// The app's mark and its two words beside a decision to sign. No card of a bot has this colour, and a test looks
  /// for it.
  public static let seal = plain(.seal)
  public static let onSeal = Compat.colour(light: 0xFFFFFF, dark: 0x14102B)
  static let sealLight: UInt32 = 0x5B3DF5
  static let sealDark: UInt32 = 0xA99BFF
}

extension Color {
  /// A fixed colour of a drawn thing, the same in light and dark.
  init(rgb: UInt32) {
    self.init(
      .sRGB, red: Double(rgb >> 16 & 255) / 255, green: Double(rgb >> 8 & 255) / 255,
      blue: Double(rgb & 255) / 255)
  }
}

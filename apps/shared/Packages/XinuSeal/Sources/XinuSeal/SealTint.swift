import Look
import SwiftUI
import XinuCompat

/// The colour of the app's mark and of its two words beside a decision to sign. No card of a bot has it, and
/// `CardHarness` looks for it.
public enum SealTint {
  public static let light: UInt32 = 0x5B3DF5
  public static let dark: UInt32 = 0xA99BFF

  public static let seal = Compat.colour(light: light, dark: dark)
  static let onSeal = Compat.colour(light: 0xFFFFFF, dark: 0x14102B)
}

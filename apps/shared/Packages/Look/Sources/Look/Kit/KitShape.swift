import SwiftUI

extension Shape where Self == RoundedRectangle {
  /// Every corner of a composed screen is continuous and has a size of `KitCorner`.
  public static func kit(_ corner: CGFloat) -> RoundedRectangle {
    RoundedRectangle(cornerRadius: corner, style: .continuous)
  }
}

extension UnevenRoundedRectangle {
  /// Round at the two leading corners only.
  public static func kit(leading corner: CGFloat) -> UnevenRoundedRectangle {
    UnevenRoundedRectangle(topLeadingRadius: corner, bottomLeadingRadius: corner)
  }
}

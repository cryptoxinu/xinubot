import Foundation

/// A colour as three parts of light, for the sums of contrast.
public struct Mix: Sendable, Equatable {
  private let parts: [Double]

  public init(_ rgb: UInt32) { parts = [16, 8, 0].map { Double((rgb >> $0) & 255) / 255 } }
  private init(parts: [Double]) { self.parts = parts }

  public func over(_ ground: Mix, _ share: Double) -> Mix {
    Mix(parts: zip(parts, ground.parts).map { $0 * share + $1 * (1 - share) })
  }

  var rgb: UInt32 { parts.reduce(0) { $0 << 8 | UInt32(($1 * 255).rounded()) } }

  private var light: Double {
    let linear = parts.map { $0 <= 0.04045 ? $0 / 12.92 : pow(($0 + 0.055) / 1.055, 2.4) }
    return 0.2126 * linear[0] + 0.7152 * linear[1] + 0.0722 * linear[2]
  }

  public func contrast(_ other: Mix) -> Double {
    let (high, low) = (max(light, other.light), min(light, other.light))
    return (high + 0.05) / (low + 0.05)
  }
}

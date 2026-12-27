/// A spot on the map.
public struct Here: Sendable, Equatable {
  public let lat: Double
  public let lon: Double

  public init(lat: Double, lon: Double) { (self.lat, self.lon) = (lat, lon) }

  /// To about a hundred metres. That is near enough for whatever is asked for it, and tells no house from the next.
  public var rounded: Here {
    Here(lat: (lat * 1000).rounded() / 1000, lon: (lon * 1000).rounded() / 1000)
  }
}

/// Where this device is, for one question at a time.
public protocol Whereabouts: Sendable {
  /// Nil when the owner does not allow it, or when the device does not find out in time.
  func now() async -> Here?
}

/// What the system lets the app know of where the device is.
public enum PlaceAccess: Sendable, Equatable {
  case notAsked, allowed, refused
}

/// A spot on the map, as the system says it. It is rounded before it goes anywhere, and nobody keeps it.
public struct Here: Sendable, Equatable {
  public let lat: Double
  public let lon: Double
  /// So many metres it may be off.
  public let accuracy: Double

  public init(lat: Double, lon: Double, accuracy: Double) {
    (self.lat, self.lon, self.accuracy) = (lat, lon, accuracy)
  }
}

/// Where this device is, for one question at a time.
@MainActor
public protocol Whereabouts: Sendable {
  var access: PlaceAccess { get }
  /// The system asks the owner, once. After a no only its own settings help.
  func ask() async -> PlaceAccess
  /// Nil when the owner does not allow it, or when the device does not find out in that time.
  func now(within limit: Duration) async -> Here?
  /// The page of the app in the settings of the system.
  func openSettings()
}

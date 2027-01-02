import LinkCore

/// The carrier of a release: iroh (R-350).
public enum RealCarrier {
  /// Xinu Host starts `xinu-link` and closes the daemon's port, and a code names the link, only where this is true.
  /// A release may have it on only once the gate of L88 is met ("Owed beyond the library").
  public static let isBuilt = true

  /// The free relays of the maker, for `LinkOrder.choose`.
  public static let freeRelays: [String] = isBuilt ? IrohCarrier.freeRelays : []

  public static func make() throws -> any LinkCarrier {
    guard isBuilt else { throw LinkError.notBuilt }
    return IrohCarrier()
  }
}

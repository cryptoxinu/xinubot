import LinkCore

/// The carrier of a release: iroh (R-350).
public enum RealCarrier {
  /// Xinu Host starts `xinu-link` and closes the daemon's port, and a code names the link, only where this is true.
  /// Before it is, the sandbox of `xinu-link` has to refuse datagrams to other programs of this Mac (L88, "Owed").
  public static let isBuilt = false

  /// The free relays of the maker, for `LinkOrder.choose`.
  public static let freeRelays: [String] = isBuilt ? IrohCarrier.freeRelays : []

  public static func make() throws -> any LinkCarrier {
    guard isBuilt else { throw LinkError.notBuilt }
    return IrohCarrier()
  }
}

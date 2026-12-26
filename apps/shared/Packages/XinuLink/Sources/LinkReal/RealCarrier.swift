import Foundation
import LinkCore

/// The carrier of a release: iroh (R-350). Its library may be used from 2026-12-28 on, so this build has none, and
/// everything that would need it is refused. It is the one file that the second part of lane L88a writes anew, with the
/// package in `Package.swift`.
public enum RealCarrier {
  /// Xinu Host starts `xinu-link` and closes the daemon's port, and a code names the link, only where this is true.
  /// Before it is, the sandbox of `xinu-link` has to refuse datagrams to other programs of this Mac (L88, "Owed").
  public static let isBuilt = false

  /// The free relays of the maker, for `LinkOrder.choose`.
  public static let freeRelays: [String] = []

  public static func make() throws -> any LinkCarrier { throw LinkError.notBuilt }
}

import Foundation

/// Where the store lives and, on a Mac, the key that seals it.
public struct StoreLocation: Sendable {
  /// Nil keeps the store in memory.
  public let folder: URL?
  public let key: Data?

  public init(folder: URL?, key: Data? = nil) {
    self.folder = folder
    self.key = key
  }

  public static let memory = StoreLocation(folder: nil)
}

public protocol MirrorVault: Sendable {
  /// False when nothing may be kept on disk.
  var persistent: Bool { get }
  /// The place of this pairing's store. Two pairings never share one.
  func open(_ pairing: PairingId) throws -> StoreLocation
  func lock()
  /// Removes the stores of all pairings, or throws.
  func destroy() throws
}

/// Keeps everything in memory. For previews, tests and a volume that is not encrypted.
public struct MemoryVault: MirrorVault {
  public init() {}
  public var persistent: Bool { false }
  public func open(_ pairing: PairingId) -> StoreLocation { .memory }
  public func lock() {}
  public func destroy() {}
}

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
  /// Gives the store of one pairing to another, in one step. When there is none left to give, it was given before.
  func move(_ pairing: PairingId, to other: PairingId) throws
  func lock()
  /// Removes the stores of all pairings, or throws.
  func destroy() throws
}

extension FileManager {
  /// A folder takes another name in one step, or has it already.
  public func give(_ folder: URL, to other: URL) throws {
    guard fileExists(atPath: folder.path(percentEncoded: false)) else { return }
    try moveItem(at: folder, to: other)
  }
}

/// Keeps everything in memory. For previews and tests.
public struct MemoryVault: MirrorVault {
  public let persistent: Bool
  /// A demo says `persistent`, and so shows what an app shows that keeps its data.
  public init(persistent: Bool = false) { self.persistent = persistent }
  public func open(_ pairing: PairingId) -> StoreLocation { .memory }
  public func move(_ pairing: PairingId, to other: PairingId) {}
  public func lock() {}
  public func destroy() {}
}

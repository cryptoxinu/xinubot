import Foundation
import XinuPlatform
import XinuSecurity

/// The folder that holds the store of the pairing, sealed with one key that lies in the Keychain. On a disk that is not
/// encrypted nothing is written, and the store lives in memory.
struct MacVault: MirrorVault {
  let folder: URL
  let keys: any StoreKeys
  let isEncrypted: @Sendable (URL) -> Bool

  /// The folder lies in the container of the app.
  static var standard: URL { .applicationSupportDirectory.appending(path: "Store") }

  init(
    folder: URL = Self.standard, keys: any StoreKeys,
    isEncrypted: @escaping @Sendable (URL) -> Bool = Self.isOnEncryptedDisk
  ) {
    self.folder = folder
    self.keys = keys
    self.isEncrypted = isEncrypted
  }

  var persistent: Bool { isEncrypted(folder) }

  func open(_ pairing: PairingId) throws -> StoreLocation {
    guard persistent else { return .memory }
    return StoreLocation(folder: place(of: pairing), key: try key())
  }

  private func key() throws -> Data {
    if let key = try keys.read() { return key }
    // Nothing can open what was sealed with a key that is gone.
    try removeFolder()
    return try keys.make()
  }

  /// The key is the same for all pairings, so only the folder takes another name.
  func move(_ pairing: PairingId, to other: PairingId) throws {
    try FileManager.default.give(place(of: pairing), to: place(of: other))
  }

  /// The key is read at each opening and kept nowhere here. The store forgets it when it closes.
  func lock() {}

  /// The key first: without it the rest is noise, also where the folder cannot be removed.
  func destroy() throws {
    let key = Result { try keys.destroy() }
    try removeFolder()
    try key.get()
  }

  private func place(of pairing: PairingId) -> URL {
    folder.appending(path: pairing, directoryHint: .isDirectory)
  }

  private func removeFolder() throws {
    guard FileManager.default.fileExists(atPath: folder.path(percentEncoded: false)) else { return }
    try FileManager.default.removeItem(at: folder)
  }

  /// Asks the disk of the nearest folder that is there already. One that does not say is taken for open.
  static func isOnEncryptedDisk(_ folder: URL) -> Bool {
    var place = folder
    while !FileManager.default.fileExists(atPath: place.path(percentEncoded: false)),
      place.pathComponents.count > 1
    { place.deleteLastPathComponent() }
    let values = try? place.resourceValues(forKeys: [.volumeIsEncryptedKey])
    return values?.volumeIsEncrypted == true
  }
}

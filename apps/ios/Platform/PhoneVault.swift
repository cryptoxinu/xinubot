import Foundation
import XinuPlatform
import XinuShared

/// The folder that holds the store of the pairing. The phone can read it only while it is unlocked, and no backup holds it.
struct PhoneVault: MirrorVault {
  let folder: URL
  /// What the extensions of the app hold. It goes with the store, in the same step of a removal.
  var shared: SharedFolder? = SharedFolder.standard

  static var standard: URL { .applicationSupportDirectory.appending(path: "Store") }
  /// Copies of files that the system carries up while the phone may be locked, each for as long as that takes. Nothing in
  /// the store can be read then.
  static var waiting: URL { .cachesDirectory.appending(path: "Uploads") }

  var persistent: Bool { true }

  func open(_ pairing: PairingId) throws -> StoreLocation {
    // The database and its journal take over the protection of the folder they are made in.
    try FileManager.default.createDirectory(
      at: folder, withIntermediateDirectories: true,
      attributes: [.protectionKey: FileProtectionType.complete])
    try FileManager.default.setAttributes(
      [.protectionKey: FileProtectionType.complete],
      ofItemAtPath: folder.path(percentEncoded: false))
    return StoreLocation(folder: folder.appending(path: pairing, directoryHint: .isDirectory))
  }

  func move(_ pairing: PairingId, to other: PairingId) throws {
    try FileManager.default.give(
      folder.appending(path: pairing, directoryHint: .isDirectory),
      to: folder.appending(path: other, directoryHint: .isDirectory))
  }

  /// The system drops the file key by itself when the phone locks. The client closes the store before that.
  func lock() {}

  func destroy() throws {
    // At the end, whatever happens here: the widgets are drawn anew without the files, and nothing is followed.
    defer { OutsideApp.clear() }
    try shared?.clear()
    guard FileManager.default.fileExists(atPath: folder.path(percentEncoded: false)) else { return }
    try FileManager.default.removeItem(at: folder)
  }
}

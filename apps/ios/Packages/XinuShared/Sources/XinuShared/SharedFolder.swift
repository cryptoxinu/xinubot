import Foundation
import XinuProtocol

/// The folder of the app group, which the app and its extensions can all open. Whatever is in it stands here. Until the
/// owner uses one of these things for the first time it holds only the address for the share menu, which tells nothing.
public struct SharedFolder: Sendable {
  public let root: URL

  public init(root: URL) { self.root = root }

  /// Nil where the build has no app group, as one that nobody signed.
  public static var standard: SharedFolder? {
    guard let group = Bundle.main.object(forInfoDictionaryKey: "XinuAppGroup") as? String,
      let root = FileManager.default.containerURL(forSecurityApplicationGroupIdentifier: group)
    else { return nil }
    return SharedFolder(root: root)
  }

  /// What was shared from other apps and waits to be sent.
  public var outbox: ShareOutbox { ShareOutbox(folder: root.appending(path: "share-outbox")) }

  private var addressFile: URL { root.appending(path: "share-address.json") }

  /// Where the share page seals to. Nil until the app was opened once after the pairing.
  public func shareAddress() -> ShareAddress? {
    (try? Data(contentsOf: addressFile))
      .flatMap { try? JSONDecoder().decode(ShareAddress.self, from: $0) }
  }

  /// Only the app calls this. The same again writes nothing.
  public func write(_ address: ShareAddress) throws {
    guard shareAddress() != address else { return }
    try JSONEncoder().encode(address)
      .write(
        to: addressFile, options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
    try addressFile.keptFromBackup()
  }

  /// The code of a new device, for the moment in which the system hands it over.
  public var pairing: PairingDrop { PairingDrop(folder: root.appending(path: "new-device")) }

  /// All of it goes when the pairing ends. What the system keeps in the container itself is not ours.
  public func clear() throws {
    for surface in WidgetSurface.allCases { try remove(surface) }
    try keepOnly([])
    if FileManager.default.fileExists(atPath: addressFile.path(percentEncoded: false)) {
      try FileManager.default.removeItem(at: addressFile)
    }
    try outbox.clear()
    try pairing.clear()
  }
}

/// The public half of the key that opens what is shared, and the name of this phone at its Mac. The private half never
/// leaves the Keychain of the app: whoever has only this can seal an envelope and open none.
public struct ShareAddress: Codable, Sendable, Equatable {
  /// As it travels (`PushKey.publicKey`).
  public let key: String
  public let device: DeviceId

  public init(key: String, device: DeviceId) { (self.key, self.device) = (key, device) }
}

extension URL {
  /// Nothing here goes into a backup: another phone could not open it.
  func keptFromBackup() throws {
    var (url, values) = (self, URLResourceValues())
    values.isExcludedFromBackup = true
    try url.setResourceValues(values)
  }
}

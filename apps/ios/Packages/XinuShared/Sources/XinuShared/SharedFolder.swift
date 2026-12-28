import Foundation

/// The folder of the app group, which the app and its extensions can all open. Whatever is in it stands here, and it is
/// empty until the owner uses one of these things for the first time.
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

  /// The code of a new device, for the moment in which the system hands it over.
  public var pairing: PairingDrop { PairingDrop(folder: root.appending(path: "new-device")) }

  /// All of it goes when the pairing ends. What the system keeps in the container itself is not ours.
  public func clear() throws {
    for surface in Surface.allCases { try remove(surface) }
    try outbox.clear()
    try pairing.clear()
  }
}

extension URL {
  /// Nothing here goes into a backup: another phone could not open it.
  func keptFromBackup() throws {
    var (url, values) = (self, URLResourceValues())
    values.isExcludedFromBackup = true
    try url.setResourceValues(values)
  }
}

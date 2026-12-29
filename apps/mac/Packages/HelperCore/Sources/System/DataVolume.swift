import Foundation
import IOKit
import XinuProtocol

/// The volume that `home-setup.sh` made for the data of this account (R-561). Whoever has to know whether it is open asks
/// here: the start of Xinu Host, each start of the daemon, `system.health` and the window "Health".
public struct DataVolume: Sendable {
  public typealias State = HealthResult.Volume

  /// Only root can write in here, so nothing of an account can stand in the way or lead root elsewhere.
  public static let base = "/Library/Application Support/XinuHome"

  /// Where it opens.
  public let place: URL
  private let list: URL

  /// Nil where the setup made none for this account. Root's folder alone says that there is one: to begin in the home folder
  /// when only the place in it is gone would look like a bot that has forgotten everything.
  public init?(base: URL = URL(filePath: DataVolume.base, directoryHint: .isDirectory)) {
    guard let account = getpwuid(getuid()).map({ String(cString: $0.pointee.pw_name) }) else {
      return nil
    }
    let folder = base.appending(path: account, directoryHint: .isDirectory)
    guard Self.facts(folder) != nil else { return nil }
    place = folder.appending(path: "data", directoryHint: .isDirectory)
    list = folder.appending(path: "installed.txt", directoryHint: .notDirectory)
  }

  /// Whether the account may write there now. Only `open` says so.
  public func state(of user: uid_t = getuid()) -> State {
    let made = made()
    if let here = Self.facts(place), let above = Self.facts(place.deletingLastPathComponent()),
      here.st_dev != above.st_dev
    {
      return made != nil && Self.identity(place) == made && here.st_uid == user ? .open : .wrong
    }
    return made.map(Self.isOnThisMac) == true ? .locked : .missing
  }

  /// Of the volume that is open there now.
  public var identity: String? { Self.identity(place) }

  /// The identity of the volume that the setup made, from the list that it keeps.
  private func made() -> String? {
    let word = "volume-id\t"
    return (try? String(contentsOf: list, encoding: .utf8))?
      .split(separator: "\n").first { $0.hasPrefix(word) }?
      .dropFirst(word.count).uppercased()
  }

  private static func path(_ url: URL) -> String {
    let path = url.path(percentEncoded: false)
    return path.count > 1 && path.hasSuffix("/") ? String(path.dropLast()) : path
  }

  private static func facts(_ url: URL) -> stat? {
    var facts = stat()
    return lstat(path(url), &facts) == 0 ? facts : nil
  }

  /// Of the volume that is open there. A new URL, because an older one remembers what it was told before.
  private static func identity(_ place: URL) -> String? {
    let values = try? URL(filePath: path(place)).resourceValues(forKeys: [.volumeUUIDStringKey])
    return values?.volumeUUIDString?.uppercased()
  }

  /// Open or not. Every account may ask macOS this, and no program has to be started for it.
  private static func isOnThisMac(_ identity: String) -> Bool {
    var volumes: io_iterator_t = 0
    let all = IOServiceMatching("AppleAPFSVolume")
    guard IOServiceGetMatchingServices(kIOMainPortDefault, all, &volumes) == KERN_SUCCESS else {
      return false
    }
    defer { IOObjectRelease(volumes) }
    while case let one = IOIteratorNext(volumes), one != 0 {
      defer { IOObjectRelease(one) }
      let own = IORegistryEntryCreateCFProperty(one, "UUID" as CFString, kCFAllocatorDefault, 0)
      if (own?.takeRetainedValue() as? String)?.uppercased() == identity { return true }
    }
    return false
  }
}

extension HealthResult.Volume {
  public var sentence: String {
    switch self {
    case .open: "The volume with the data of Xinu Bot is open."
    case .locked:
      "The volume with the data of Xinu Bot is not open. This Mac opens it when it starts, which can take a minute. "
        + "If this stays, run home-setup.sh again as an administrator."
    case .missing:
      "The volume with the data of Xinu Bot is not on this Mac. Xinu Bot does not start, because it would begin with "
        + "nothing. If this Mac was only being set up, run home-setup.sh again as an administrator. If not, your data "
        + "comes back from a backup."
    case .wrong, .unknown:
      "Where the data of Xinu Bot belongs, another volume is open, or one that is not its own. Xinu Bot does not start, "
        + "so that it writes nothing there. Restart this Mac. If this stays, run home-setup.sh again as an administrator."
    }
  }
}

extension MacFacts {
  /// Why nothing may write the data now. Nil when it may: the volume is open, or the setup made none.
  public var closedVolume: DataVolume.State? { volume().flatMap { $0 == .open ? nil : $0 } }
}

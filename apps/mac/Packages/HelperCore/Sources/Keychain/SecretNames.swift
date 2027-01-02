import Foundation

/// The forms of a secret's name (contracts, section 8). Any other name does not exist.
public enum SecretName: Equatable, Sendable {
  case identity, link, push, backup
  /// Of a copy that a person sends back to a hosted installation. It lies beside the key in force until the copy is in
  /// place, or its end (R-725).
  case incoming
  /// Of the digests that the forms on the web leave behind. The daemon makes it once, and nothing of it is in its store.
  case errands
  case provider, hook, connector, mcp, site
  /// The key of one line of use of a system that a bot built, which the daemon adds to its requests.
  case system
  /// Of the devices at home: only `xinu-house` gets it, and the daemon never does.
  case house

  public init?(_ name: String) {
    switch name {
    case "daemon.identity": self = .identity
    case "link.host": self = .link
    case "push.apns": self = .push
    case "backup.key": self = .backup
    case "backup.incoming": self = .incoming
    case "errands.key": self = .errands
    // The keys of now, and those of devices that nobody knows any more. A driver with a key of its own adds its name here.
    case "house.fabric", "house.link.lost": self = .house
    default:
      let parts = name.split(separator: ".", omittingEmptySubsequences: false)
      guard parts.count >= 2, parts.dropFirst().allSatisfy(Self.isId) else { return nil }
      switch (parts[0], parts.count) {
      // The key of a provider, or of one of several profiles with it.
      case ("provider", 2), ("provider", 3): self = .provider
      case ("hook", 2): self = .hook
      case ("connector", 2): self = .connector
      case ("mcp", 2): self = .mcp
      case ("system", 2): self = .system
      case ("site", 3): self = .site
      default: return nil
      }
    }
  }

  private static func isId(_ text: Substring) -> Bool {
    let plain = text.utf8.allSatisfy { byte in
      switch byte {
      case UInt8(ascii: "a")...UInt8(ascii: "z"), UInt8(ascii: "A")...UInt8(ascii: "Z"),
        UInt8(ascii: "0")...UInt8(ascii: "9"), UInt8(ascii: "-"), UInt8(ascii: "_"):
        true
      default: false
      }
    }
    return plain && (1...128).contains(text.utf8.count) && text.first != "-" && text.first != "_"
  }

  var mayRead: Bool { ![.site, .link, .house].contains(self) }
  /// What belongs to a sign-in at a site is written only by the operation that the owner signed for it.
  /// The backup key comes from the owner's paper alone, in the window for it.
  var mayPut: Bool { ![.identity, .link, .site, .backup, .incoming, .house].contains(self) }
  var isBundle: Bool { self == .connector || self == .mcp }
  public var mayDelete: Bool {
    ![.identity, .link, .push, .backup, .errands, .house].contains(self)
  }
}

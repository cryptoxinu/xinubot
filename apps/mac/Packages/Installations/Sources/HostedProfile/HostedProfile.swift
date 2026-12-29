import Foundation

/// What a hosted installation does without at first (R-250). macOS gives some permissions to an app for every account at
/// once, so the helper says no by itself, before it looks at any permission.
public enum HostedProfile {
  /// Every operation of these: the screen and the input of the host, the Mac's own stores, the folders of the host, other
  /// machines, the bot's own Mac and containers, and the house of whoever lives there with all that is near (R-486).
  static let namespaces: Set = [
    "desktop", "apple", "files", "node", "vm", "container", "house", "near",
  ]
  /// These too: a search over the folders of the host, and the mark of the network at home, on which a house hangs.
  static let operations: Set = ["system.file_find", "system.network_mark"]

  public static func refuses(_ method: String) -> Bool {
    let namespace = method.prefix { $0 != "." }
    return namespaces.contains(String(namespace)) || operations.contains(method)
  }

  /// A device that may not be let in: another Mac that works for the bot, and an approval key on a Mac that runs Xinu Host.
  public static func refuses(deviceKind: String, hostInstalled: Bool, hasApprovalKey: Bool) -> Bool
  {
    deviceKind == "node" || (hostInstalled && hasApprovalKey)
  }
}

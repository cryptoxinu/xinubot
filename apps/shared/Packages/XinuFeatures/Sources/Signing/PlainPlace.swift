import Foundation

/// A place as people name it. What gets signed keeps its whole address or path under "Technical details".
enum PlainPlace {
  /// "shop.example". Only what is usual goes: a port, a sign-in before the name or a site without a lock stays in sight,
  /// and so does every sign of a page below the site.
  static func site(_ address: String) -> String {
    let secure = "https://"
    guard address.hasPrefix(secure) else { return address }
    let bare = address.dropFirst(secure.count)
    let isWholeSite =
      bare.firstIndex { "/?#".contains($0) } == bare.indices.last && bare.hasSuffix("/")
    return String(isWholeSite ? bare.dropLast() : bare)
  }

  /// "Documents › Taxes", as the Finder shows it. The home folder of whoever uses the Mac is not named.
  static func folder(_ path: String) -> String {
    var parts = path.split(separator: "/").map(String.init)
    if parts.count > 2, parts[0] == "Users" {
      parts.removeFirst(2)
    } else if parts.first == "Volumes", parts.count > 1 {
      parts.removeFirst()
    }
    if parts.starts(with: ["Library", "Mobile Documents"]), parts.count > 2 {
      parts.replaceSubrange(0..<3, with: ["iCloud Drive"])
    }
    return parts.isEmpty ? path : parts.joined(separator: " › ")
  }

  /// "plan.txt in oven": its name and the folder that it is in.
  static func file(_ path: String) -> String {
    let parts = path.split(separator: "/")
    guard let name = parts.last else { return path }
    return parts.count > 1 ? "\(name) in \(parts[parts.count - 2])" : String(name)
  }
}

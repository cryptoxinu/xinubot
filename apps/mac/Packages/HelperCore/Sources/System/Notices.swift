import Foundation

/// Shows a notice of the system. It never asks for the right to do so.
public protocol Notifying: Sendable {
  /// False when notices are not allowed.
  func show(title: String, text: String) async -> Bool
}

/// The title comes from the code, so that the daemon cannot make a notice look like another program's.
public func noticeTitle(_ code: String) -> String {
  switch code {
  case "date_near": "A date is near"
  case "daemon_down": "Xinu Bot is not running"
  case "daemon_trouble": "Xinu Bot is in trouble"
  case "needs_owner": "Xinu Bot needs you"
  case "security": "Security alert from Xinu Bot"
  case "disk_low": "Little disk space"
  case "backup": "Backup"
  default: "Xinu Bot"
  }
}

/// One line without marks that turn or hide text.
func plainText(_ text: String) -> String {
  let lines = text.unicodeScalars.map { scalar -> Character in
    switch scalar.properties.generalCategory {
    case .control, .lineSeparator, .paragraphSeparator: " "
    case .format, .surrogate, .privateUse: "\u{FFFD}"
    default: Character(scalar)
    }
  }
  return String(lines.filter { $0 != "\u{FFFD}" })
}

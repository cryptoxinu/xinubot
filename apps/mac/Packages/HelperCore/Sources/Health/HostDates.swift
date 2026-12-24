import Foundation
import XinuProtocol

/// The dates that only this Mac can read (rule 29). Each source stands alone: one that fails hides no other.
public struct HostDates: Sendable, Equatable {
  public var rows: [DateRow] = []
  /// The names of the sources that could not be read.
  public var notKnown: [String] = []

  public static let notice = 14 * 24 * 60 * 60 * 1000

  /// `profile` is the content of the embedded provisioning profile; nil when the build has none.
  public static func read(profile: Data?, network: CommandResult?, membershipEnds: Int?) -> Self {
    var dates = Self()
    if let profile {
      if let end = profileEnd(profile) {
        dates.rows.append(
          DateRow(
            kind: "mac_profile", name: "Mac profile", at: end,
            action: "Install a newer build of Xinu Host."))
      } else {
        dates.notKnown.append("Mac profile")
      }
    }
    switch networkEnd(network) {
    case .at(let end):
      dates.rows.append(
        DateRow(
          kind: "network_key", name: "Private-network key", at: end,
          action: "Sign this Mac in to the private network again, or turn off key expiry for it."))
    case .never: break
    case .notKnown: dates.notKnown.append("Private-network key")
    }
    if let membershipEnds {
      dates.rows.append(
        DateRow(
          kind: "membership", name: "Developer membership", at: membershipEnds,
          action: "Renew the membership with Apple."))
    } else {
      dates.notKnown.append("Developer membership")
    }
    return dates
  }

  /// The profile is a signed container around a property list. Only the date is taken from it, and nothing is trusted
  /// for it, so the signature is not checked here.
  static func profileEnd(_ data: Data) -> Int? {
    guard let start = data.range(of: Data("<?xml".utf8)),
      let end = data.range(of: Data("</plist>".utf8), in: start.lowerBound..<data.endIndex),
      let list = try? PropertyListSerialization.propertyList(
        from: data[start.lowerBound..<end.upperBound], format: nil) as? [String: Any]
    else { return nil }
    return (list["ExpirationDate"] as? Date)?.millis
  }

  private enum End {
    case at(Int)
    case never, notKnown
  }

  private static func networkEnd(_ status: CommandResult?) -> End {
    guard let status, status.status == 0,
      case .object(let fields)? = try? JSONDecoder().decode(
        JSONValue.self, from: Data(status.output.utf8)),
      case .object(let own)? = fields["Self"]
    else { return .notKnown }
    guard let text = own["KeyExpiry"]?.text else { return .never }
    // Fractions of a second are of no use here, and only some forms of the reader take them.
    let whole = text.replacing(/\.\d+/, with: "")
    guard let date = try? Date(whole, strategy: .iso8601) else { return .notKnown }
    return .at(date.millis)
  }
}

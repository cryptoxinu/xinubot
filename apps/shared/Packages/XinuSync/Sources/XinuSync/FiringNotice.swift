import CryptoKit
import Foundation
import XinuPlatform
import XinuProtocol
import XinuStore

/// One firing of a reminder as its notice knows it. What the device sets itself and what the daemon pushes for the same
/// firing have one id, so that the later takes the place of the earlier and it is there once.
public struct FiringNotice: Sendable, Equatable {
  public static let prefix = "rem_"
  private static let place = "reminder"

  public let bot: Slug
  public let slug: Slug
  public let firing: String

  public init(bot: Slug, slug: Slug, firing: String) {
    self.bot = bot
    self.slug = slug
    self.firing = firing
  }

  /// The id of a firing may be longer than the 64 bytes that Apple takes, so the notice has the start of its digest. The
  /// daemon makes the same one.
  public static func id(of firing: String) -> String {
    let digest = SHA256.hash(data: Data(firing.utf8))
    return prefix + digest.prefix(16).map { String(format: "%02x", $0) }.joined()
  }

  public var id: String { Self.id(of: firing) }

  /// With the notices that stand behind an alarm: the Mac does not know that a phone has one, and it is over with its
  /// reminder (R-641).
  static func whole(_ notices: [String]) -> [String] {
    notices + notices.filter { $0.hasPrefix(prefix) }.map(AlarmRecord.net(behind:))
  }

  /// The firing that this one says again, or its own: `rem:atlas/r-water:g:<key>:2` says `rem:atlas/r-water:<key>` for the
  /// second time. Whoever answers one of them has answered all.
  public static func root(of firing: String) -> String {
    let parts = firing.split(separator: ":", omittingEmptySubsequences: false)
    guard parts.count > 4, parts[2] == "g", Int(parts[parts.count - 1]) != nil else {
      return firing
    }
    return (parts[..<2] + parts[3...].dropLast()).joined(separator: ":")
  }
  public var route: String { "POST /reminders/\(bot)/\(slug)/state" }

  /// It goes with a notice, beside what a tap on it opens.
  public init?(_ url: URL) {
    guard url.scheme == AppLink.scheme,
      let items = URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems,
      let named = items.first(where: { $0.name == Self.place })?.value,
      let firing = items.first(where: { $0.name == "firing" })?.value, !firing.isEmpty
    else { return nil }
    let parts = named.split(separator: "/", omittingEmptySubsequences: false).map(String.init)
    guard parts.count == 2, parts.allSatisfy(Self.isSlug) else { return nil }
    self.init(bot: parts[0], slug: parts[1], firing: firing)
  }

  /// Of one that this device set itself. No card is here yet, so a tap opens the app as it is.
  public var url: URL {
    var address = URLComponents()
    address.scheme = AppLink.scheme
    address.host = Self.place
    address.queryItems = [
      URLQueryItem(name: Self.place, value: "\(bot)/\(slug)"),
      URLQueryItem(name: "firing", value: firing),
    ]
    return address.url!
  }

  private static func isSlug(_ part: String) -> Bool {
    !part.isEmpty && part.count <= 64
      && part.allSatisfy { $0.isASCII && ($0.isLetter || $0.isNumber || "-_".contains($0)) }
  }
}

extension Notifier {
  /// What this device says by itself and the daemon knows better.
  func withdraw(_ held: [HeldGone]) async {
    for old in held { await withdraw(FiringNotice.whole(old.ids), setBefore: old.before) }
  }

  /// What was answered on another device.
  func withdraw(answered ids: [String]) async {
    if !ids.isEmpty { await withdraw(FiringNotice.whole(ids)) }
  }
}

extension Mutation {
  /// "In an hour" counts from when the owner said it, however long the way to the Mac takes. An older daemon is not told.
  func said(at now: Date) -> Mutation {
    let isOfReminder =
      route == "POST /reminders"
      || (route.hasPrefix("POST /reminders/") && route.hasSuffix("/state"))
    guard isOfReminder, body["said"] == nil else { return self }
    return Mutation(
      kind: kind, route: route, body: body.merging(["said": .integer(Int64(now.millis))]) { $1 },
      expiresAt: expiresAt, threadId: threadId, cardId: cardId)
  }
}

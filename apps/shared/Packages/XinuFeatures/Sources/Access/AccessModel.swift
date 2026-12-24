import Foundation
import Observation
import XinuProtocol
import XinuSync

/// Whom a message goes to, as full access tells them apart (R-265).
enum PeopleKind: String, CaseIterable, Sendable {
  case known, new, group, site
  case wroteFirst = "wrote_first"
  case everybody = "public"

  static let shown: [PeopleKind] = [.known, .wroteFirst, .new, .group, .everybody, .site]
  var key: String { "send.\(rawValue)" }
}

/// The owner's choice of full access: for every bot, and for one that has a choice of its own.
@MainActor @Observable
public final class AccessModel {
  enum Choice: Equatable, Sendable {
    case askFirst
    /// Signed for this list of what is turned on.
    case full(Sha256)
  }

  private(set) var rules: Rules?
  private let workspace: Workspace
  static let every = "full_access"

  init(workspace: Workspace, rules: Rules? = nil) {
    self.workspace = workspace
    self.rules = rules
  }

  /// What was known before stays when the Mac does not answer.
  func load() async {
    if let new = try? await workspace.rules() { rules = new }
  }

  // MARK: What stands

  /// Nil: the daemon of this Mac has no full access yet, or nobody knows.
  var manifest: Sha256? { rules?.fullAccess?.manifest }

  static func key(_ bot: Slug?) -> String { bot.map { "\($0).\(every)" } ?? every }

  private func item(_ key: String) -> Rules.Item? {
    rules?.items.first { $0.kind == "thing_setting" && $0.key == key }
  }

  /// What was chosen for this bot alone, or for every bot. Nil when nothing was.
  func choice(_ bot: Slug?) -> Choice? {
    guard let item = item(Self.key(bot)) else { return nil }
    guard item.counts, case .object(let value) = item.value, value["choice"] == .string("on"),
      case .string(let list)? = value["manifest"]
    else { return .askFirst }
    return .full(list)
  }

  private func holds(_ bot: Slug?) -> Choice { choice(bot) ?? choice(nil) ?? .askFirst }
  func isFull(_ bot: Slug?) -> Bool { holds(bot) != .askFirst }

  /// This version can do more than was signed for. Until it is signed, what is new asks.
  func hasNews(_ bot: Slug?) -> Bool {
    guard let manifest, case .full(let list) = holds(bot) else { return false }
    return list != manifest
  }

  /// Bots that do not follow the choice for every bot.
  var own: [Slug] {
    (rules?.items ?? []).filter { $0.kind == "thing_setting" }
      .compactMap { $0.key.hasSuffix(".\(Self.every)") ? $0.key : nil }
      .map { String($0.dropLast(Self.every.count + 1)) }.sorted()
  }

  func sends(to kind: PeopleKind) -> Bool {
    item(kind.key).map { $0.counts && $0.value == .string("send") } ?? false
  }

  // MARK: Changing it

  /// Turns it on for one bot or for every bot. The first time, mail to people the owner knows goes with it, and the same
  /// signature covers both.
  func turnOn(_ bot: Slug?) async throws -> OwnerBody? {
    guard let manifest else { return nil }
    var settings = [
      (
        key: Self.key(bot),
        value: JSONValue.object(["choice": .string("on"), "manifest": .string(manifest)])
      )
    ]
    if item(PeopleKind.known.key) == nil {
      settings.append((key: PeopleKind.known.key, value: .string("send")))
    }
    return try await change(settings)
  }

  /// Holds at once and needs no face.
  func askFirst(_ bot: Slug?) async throws -> OwnerBody? {
    try await change([(key: Self.key(bot), value: .string("ask_first"))])
  }

  func followEvery(_ bot: Slug) async throws -> OwnerBody? {
    try await change([(key: Self.key(bot), value: .null)])
  }

  func set(_ kind: PeopleKind, sends: Bool) async throws -> OwnerBody? {
    try await change([(key: kind.key, value: .string(sends ? "send" : "show"))])
  }

  /// What the owner has to sign for this change, or nil when it holds already.
  private func change(_ settings: [(key: String, value: JSONValue)]) async throws -> OwnerBody? {
    let answer = try await workspace.change(settings: settings)
    await load()
    guard answer.inForce != true else { return nil }
    return .policy(
      OwnerPolicy(
        expiresAt: 0, epoch: 0, deviceId: "", nonce: "", pendingId: answer.pendingId,
        diffDigest: answer.diffDigest, policyVersion: answer.policyVersion,
        automations: answer.automations))
  }
}

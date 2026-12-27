import Foundation
import Observation
import XinuCards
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

/// "Ask first" did not reach the Mac.
struct StillOn: Error {
  static let words =
    "Full access is still on: your bot’s computer did not get this. Try again once it can be reached."
}

/// The owner's choice of full access: for every bot, and for one that has a choice of its own.
@MainActor @Observable
public final class AccessModel {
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

  /// Nobody knows what holds, and the Mac will not say it soon.
  var isOutOfReach: Bool {
    rules == nil && !workspace.link.isLive && workspace.link != .connecting
  }

  // MARK: What stands

  /// Nil: the daemon of this Mac has no full access yet, or nobody knows.
  var manifest: Sha256? { rules?.fullAccess?.manifest }

  private static func key(_ bot: Slug?) -> String { bot.map { "\($0).\(every)" } ?? every }

  private func entry(_ bot: Slug?) -> Rules.FullAccess.OfBot? {
    bot.flatMap { bot in rules?.fullAccess?.bots.first { $0.bot == bot } }
  }
  private func item(_ key: String) -> Rules.Item? {
    rules?.items.first { $0.kind == "thing_setting" && $0.key == key }
  }

  private func standing(_ bot: Slug?) -> Rules.FullAccess.Standing {
    entry(bot).map { .init($0.holds, news: $0.news) } ?? rules?.fullAccess?.every ?? .init(.none)
  }

  /// This bot does not follow the choice for every bot.
  func isOwn(_ bot: Slug) -> Bool { entry(bot)?.own ?? false }
  func isFull(_ bot: Slug?) -> Bool { standing(bot).holds == .full }
  /// Full access is signed for this bot, and its mode is to only look things up. The mode comes first, so nothing is on.
  func waitsForMode(_ bot: Slug?) -> Bool { isFull(bot) && (bot.map(onlyReads) ?? false) }
  /// The mode of this bot is to only look things up, whatever is signed or not.
  func onlyReads(_ bot: Slug) -> Bool { entry(bot)?.onlyReads == true }
  /// Those that only look things up, whatever is signed for every bot.
  var onlyReading: [Slug] {
    (rules?.fullAccess?.bots ?? []).filter { $0.onlyReads == true }.map(\.bot).sorted()
  }
  /// The owner signed for a list that this version does not have, so nothing is on.
  func isOfOtherVersion(_ bot: Slug?) -> Bool { standing(bot).holds == .otherVersion }
  /// This version can do more than was signed for. Until it is signed, what is new asks.
  func hasNews(_ bot: Slug?) -> Bool { isFull(bot) && standing(bot).news }
  /// Whether anything that full access turns on reaches other people. As long as nothing does, no message goes out.
  var reaches: Bool { rules?.fullAccess?.reaches ?? false }

  /// The owner said something for every bot. Until then each goes by its own mode.
  var hasChosen: Bool { standing(nil).holds != .none }
  /// "Ask first" for every bot would change something: it was not said yet, or a bot has full access of its own.
  var canAskFirst: Bool {
    rules?.fullAccess != nil && (standing(nil).holds != .askFirst || own.contains { isFull($0) })
  }

  /// Bots that do not follow the choice for every bot.
  var own: [Slug] { (rules?.fullAccess?.bots ?? []).filter(\.own).map(\.bot).sorted() }

  func sends(to kind: PeopleKind) -> Bool {
    item(kind.key).map { $0.counts && $0.value == .string("send") } ?? false
  }

  /// The folders of the Mac that bots may use.
  var folders: [Rules.Folder] { rules?.folders ?? [] }

  /// What one bot, or any of them, may do without asking for good. One for a single task ends with it.
  func grants(of bot: Slug?) -> [Rules.Grant] {
    (rules?.grants ?? []).filter { grant in
      grant.body.map { $0.scope == .standing && (bot == nil || $0.bot == bot) } ?? false
    }
  }

  /// Those of which this device is told only that they are there.
  var hiddenGrants: [Rules.Grant] { (rules?.grants ?? []).filter { $0.body == nil } }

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

  /// Holds at once and needs no face. The Mac has to hear of it: nothing is kept for later, for the owner could take what
  /// waits for what holds.
  func askFirst(_ bot: Slug?) async throws -> OwnerBody? {
    do {
      return try await change([(key: Self.key(bot), value: .string("ask_first"))])
    } catch {
      // The Mac may have heard it although its answer was lost.
      await load()
      if standing(bot).holds == .askFirst { return nil }
      throw isFull(bot) ? StillOn() : error
    }
  }

  func followEvery(_ bot: Slug) async throws -> OwnerBody? {
    try await change([(key: Self.key(bot), value: .null)])
  }

  func set(_ kind: PeopleKind, sends: Bool) async throws -> OwnerBody? {
    try await change([(key: kind.key, value: .string(sends ? "send" : "show"))])
  }

  /// The newer signature takes the place of the one before.
  func change(_ folder: Rules.Folder, mayWrite: Bool) async throws -> SigningRequest? {
    try await .owner(
      OwnerAsk.folder(
        [
          "kind": .string("folder"), "path": .string(folder.path), "label": .string(folder.label),
          "access": .string(mayWrite ? "write" : "read"), "space": .string(folder.space),
        ], workspace
      ).body)
  }

  /// A permission is a term of a sheet. The old one comes off, and the new one covers exactly what was asked for here, so
  /// that it can also be less. Its numbers are not named, for the Mac knows them as they are now. What else is on the
  /// sheet stays. `folder`: the one that has taken the place of its own, and there the Mac knows no numbers yet.
  func change(
    _ grant: GrantBody, tainted: Bool? = nil, disclosure: Bool? = nil, folder: FolderId? = nil
  ) async throws -> SigningRequest? {
    let isNew = folder != nil
    let term = TermDraft(
      tool: grant.tool, operation: grant.operation,
      subject: folder.map { .folder(FolderSubject(folderId: $0)) } ?? grant.subject,
      covers: grant.covers, perDay: isNew ? grant.perDay : nil,
      sameText: isNew ? grant.sameText : nil, errand: grant.errand,
      coversTainted: tainted ?? grant.coversTainted,
      coversDisclosure: disclosure ?? grant.coversDisclosure, codeSource: grant.codeSource)
    // One from before there were sheets goes on the list of what is allowed from now on.
    let isTerm = grant.mandateId != nil
    let draft = MandateDraft(
      mandateId: grant.mandateId, bot: grant.bot, space: grant.space,
      everyday: isTerm ? nil : true, add: [term], remove: isTerm ? [grant.grantId] : nil)
    return .mandate([try await workspace.draw(draft)])
  }

  /// Both hold at once and need no face.
  func close(_ folder: Rules.Folder) async throws -> SigningRequest? {
    try await workspace.close(folder: folder.id)
    await load()
    return nil
  }

  func end(_ grant: Rules.Grant) async throws -> SigningRequest? {
    try await workspace.revoke(grant: grant.id)
    await load()
    return nil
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

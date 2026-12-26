import Foundation
import XinuProtocol
import XinuSigning

/// The newest that the owner signed for each rule of the policy, kept where the daemon cannot reach it. The daemon asks
/// here whether a rule in its database is still that one, so an old row that somebody put back counts for nothing.
public struct PolicyRules: Sendable {
  /// A raise for one run ends with the run, and no run waits for longer.
  static let runLife = 30 * 24 * 60 * 60 * 1000
  /// How far an epoch may be ahead: a restore gives it the seconds of its time.
  static let epochSkew = 24 * 60 * 60
  /// How far the end of a signed limit may lie ahead. Limits go by it, so one of next year would shut out all before.
  static let limitAhead = 15 * 60 * 1000
  /// A version of the policy goes up one by one. One that leaps, or that is beyond this, was never shown to the owner,
  /// and would leave no room for those that come.
  static let topVersion = 1 << 40
  static let versionLeap = 1 << 20
  /// What needs no signature is bounded, so that nobody fills the Keychain with it.
  static let mostClosed = 2000

  private let state: StateBox
  public init(state: StateBox) { self.state = state }

  public var known: PolicyKnown {
    let state = state.now
    let ones: [String: HelperState.ClosedOne] = state.closedOnes ?? [:]
    return PolicyKnown(
      remembers: state.policyRules != nil || state.keys.isEmpty,
      rules: (state.policyRules ?? [:]).sorted { $0.key < $1.key }.map { name, rule in
        let parts = name.split(separator: " ", maxSplits: 1, omittingEmptySubsequences: false)
        return KnownRule(
          kind: String(parts[0]), key: String(parts[1]), epoch: rule.epoch, revision: rule.top,
          digest: rule.digest, removed: rule.removed, closed: rule.closed)
      },
      closed: ones.sorted { $0.key < $1.key }.map { name, one in
        let parts = name.split(separator: " ", maxSplits: 1, omittingEmptySubsequences: false)
        return ClosedThing(
          kind: .init(rawValue: String(parts[0])), key: String(parts[1]), value: one.value,
          path: one.path)
      },
      grants: state.revokedGrants.sorted(),
      keys: state.keys.filter { $0.value.state == .retired }.keys.sorted(),
      devices: state.devices.filter(\.value.revoked).keys.sorted())
  }

  /// Checks the signature with the keys of this Mac, and remembers the rule when it is the newest.
  public func seen(_ rule: PolicyRule, now: Date) throws -> PolicyVerdict.Verdict {
    try state.change { Self.see(rule, &$0, now) }
  }

  /// Many in their order and in one step, for each step is a write of its own. One that says neither or both is refused.
  public func told(_ all: [ToldRule], now: Date) throws -> [PolicyVerdict.Verdict] {
    try state.change { state in
      var said: [PolicyVerdict.Verdict] = []
      for one in all {
        switch (one.seen, one.closed) {
        case (let rule?, nil): said.append(Self.see(rule, &state, now))
        case (nil, let what?): said.append(Self.close(what, &state, now))
        default: said.append(.refused)
        }
      }
      return said
    }
  }

  private static func see(
    _ rule: PolicyRule, _ state: inout HelperState, _ now: Date
  ) -> PolicyVerdict.Verdict {
    guard let own = state.epoch, let signed = Self.signed(rule, state), signed.epoch >= own,
      signed.epoch <= max(own, Int(now.timeIntervalSince1970) + Self.epochSkew),
      Self.isInRange(rule, signed, state, now)
    else { return .refused }
    let name = "\(rule.kind.rawValue) \(rule.key)"
    if rule.kind == .denial {
      state.closedOnes?[name] = nil
      return .current
    }
    let before = state.policyRules?[name]
    if let before, before.digest == signed.digest {
      return before.closed == nil ? .current : .old
    }
    // What a bot had that is gone comes from the rule of the whole bot as well.
    let bot = rule.key.prefix { $0 != "." }
    let gone = rule.kind == .botPermission ? state.policyRules?["bot_permission \(bot).*"] : nil
    let all = [before, gone].compactMap(\.self)
    let limit = now.millis - AuthorityVerifier.margin
    let isNamed = all.contains { rule in
      rule.begun?[signed.digest].map { rule.closed != nil || $0 > limit } ?? false
    }
    guard !isNamed, all.allSatisfy({ signed.epoch >= $0.epoch }) else { return .old }
    let same = all.filter { $0.epoch == signed.epoch }
    let top = same.map(\.top).max() ?? 0
    let isNewer = signed.revision.map { $0 > top } ?? (signed.expiresAt > limit)
    guard same.isEmpty || isNewer else { return .old }
    let earlier = Self.numbers(rule.earlier, of: rule.kind == .limit, state, now, signed.epoch)
    let floor = earlier?.epoch == signed.epoch ? earlier?.revision ?? 0 : 0
    let kept = (before?.begun ?? [:]).filter { $0.value > limit }
    var begun = Self.named(kept, rule.earlier?.bodies ?? [], &state, now)
    if signed.revision == nil { begun[signed.digest] = signed.expiresAt }
    state.policyRules = state.policyRules ?? [:]
    state.policyRules?[name] = .init(
      epoch: signed.epoch, revision: signed.revision ?? max(top, floor),
      digest: signed.digest, removed: rule.value == .null, begun: begun.isEmpty ? nil : begun)
    return .current
  }

  /// Takes away what the owner took away without a signature. Nothing here can open anything, so it asks for none. It can
  /// be told late, as when there was no room for it. What the owner has signed after it stays.
  public func closed(_ p: PolicyClosed, now: Date) throws -> PolicyVerdict.Verdict {
    try state.change { Self.close(p, &$0, now) }
  }

  private static func close(
    _ p: PolicyClosed, _ state: inout HelperState, _ now: Date
  ) -> PolicyVerdict.Verdict {
    let name = "\(p.kind.rawValue) \(p.key)"
    if p.kind == .folder || p.kind == .denial {
      var ones = state.closedOnes ?? [:]
      if let one = ones[name] {
        // An earlier version told it without its path.
        if p.kind == .folder, one.path == nil, let path = p.path {
          state.closedOnes?[name]?.path = path
        }
        return .current
      }
      guard ones.count < Self.mostClosed, p.kind == .folder || p.value != nil
      else { return .refused }
      let isFolder = p.kind == .folder
      ones[name] = .init(
        at: now.millis, value: isFolder ? nil : p.value, path: isFolder ? p.path : nil)
      state.closedOnes = ones
      state.policyRules = state.policyRules ?? [:]
      return .current
    }
    state.policyRules = state.policyRules ?? [:]
    let isBot = p.kind == .botPermission && p.key.utf8.suffix(2).elementsEqual(".*".utf8)
    if isBot {
      // All of a bot at once, so that nobody can take away a single one that holds the bot back.
      let bot = Array(name.dropLast(1).utf8)
      for (name, rule) in state.policyRules ?? [:]
      where !rule.removed && name.utf8.starts(with: bot) && !Self.isAfter(rule, p.earlier) {
        state.policyRules?[name]?.closed = .bot
      }
      if p.earlier == nil { return .current }
    }
    let before = state.policyRules?[name]
    let unsigned = state.policyRules?.values.count { $0.digest.isEmpty } ?? 0
    guard before != nil || unsigned < Self.mostClosed else { return .refused }
    let begun = Self.named(before?.begun ?? [:], p.earlier?.bodies ?? [], &state, now)
    var rule = before ?? .init(epoch: state.epoch ?? 0, revision: 0, digest: "", removed: false)
    if !Self.isAfter(rule, p.earlier) {
      rule.closed = rule.closed ?? (isBot ? .bot : .rule)
      rule.removed = isBot
    }
    rule.begun = begun.isEmpty ? nil : begun
    if let earlier = Self.numbers(p.earlier, of: p.kind == .limit, state, now),
      earlier.epoch >= rule.epoch
    {
      if earlier.epoch > rule.epoch {
        (rule.epoch, rule.revision, rule.floor) = (earlier.epoch, 0, nil)
      }
      rule.floor = max(rule.floor ?? 0, earlier.revision)
    }
    state.policyRules?[name] = rule
    return .current
  }

  /// Whether the owner signed this rule after all that the daemon says was signed `earlier`. A body without a version has
  /// that of its moment, so at the same one it goes by its name.
  private static func isAfter(_ rule: HelperState.SignedRule, _ earlier: SignedEarlier?) -> Bool {
    guard let earlier, !rule.digest.isEmpty, !earlier.bodies.contains(rule.digest) else {
      return false
    }
    if rule.epoch != earlier.epoch { return rule.epoch > earlier.epoch }
    let hasNoVersion = rule.begun?[rule.digest] != nil
    return rule.revision > earlier.revision || (hasNoVersion && rule.revision == earlier.revision)
  }

  /// What the daemon says was signed earlier, held to what can be true: under an epoch in which the owner signed
  /// something, and no version that leaps. So nobody shuts out with it what the owner signs later. `signs`: the epoch
  /// of what they sign just now.
  private static func numbers(
    _ earlier: SignedEarlier?, of isLimit: Bool, _ state: HelperState, _ now: Date,
    _ signs: Int = 0
  ) -> (epoch: Int, revision: Int)? {
    guard let earlier, let own = state.epoch else { return nil }
    let signed = (state.policyRules ?? [:]).filter { !$0.value.digest.isEmpty }
    let last = max(own, signs, signed.values.map(\.epoch).max() ?? own)
    guard earlier.epoch >= own, earlier.epoch <= last else { return nil }
    let its = signed.filter { !$0.key.hasPrefix("limit ") && $0.value.epoch == earlier.epoch }
    let newest = its.values.map(\.revision).max() ?? 0
    let most = isLimit ? now.millis + limitAhead : min(topVersion, newest + versionLeap)
    return (earlier.epoch, min(earlier.revision, most))
  }

  /// Adds the bodies that the daemon only names, as long as there is room. Those of a closed rule stay past their end,
  /// for nothing signed has taken their place, but they make room for new ones, the oldest first.
  private static func named(
    _ begun: [String: Int], _ bodies: [String], _ state: inout HelperState, _ now: Date
  ) -> [String: Int] {
    let limit = now.millis - AuthorityVerifier.margin
    let new = Set(bodies).subtracting(begun.keys)
    let count = (state.policyRules ?? [:]).values.reduce(0) { $0 + ($1.begun?.count ?? 0) }
    var all = begun
    var room = mostClosed - count
    if room < new.count {
      let ended = (state.policyRules ?? [:]).flatMap { name, rule in
        (rule.begun ?? [:]).filter { $0.value <= limit && $0.key != rule.digest }
          .map { (end: $0.value, name: name, digest: $0.key) }
      }.sorted { ($0.end, $0.name, $0.digest) < ($1.end, $1.name, $1.digest) }
      for (_, name, digest) in ended.prefix(new.count - room) {
        state.policyRules?[name]?.begun?[digest] = nil
        all[digest] = nil
        room += 1
      }
    }
    for digest in bodies where all[digest] == nil && room > 0 {
      all[digest] = now.millis + runLife
      room -= 1
    }
    return all
  }

  /// Forgets the raises of runs that are long over, and the names that have ended, but for those of closed rules. The
  /// health check calls it.
  public func prune(now: Date) throws {
    let (limit, ended) = (now.millis - Self.runLife, now.millis - AuthorityVerifier.margin)
    try state.change { state in
      for (name, rule) in state.policyRules ?? [:] {
        let begun = (rule.begun ?? [:]).filter { $0.value > ended || $0.key == rule.digest }
        // Of one that is closed under an epoch that nobody has signed under yet, only the names say so.
        if name.hasPrefix("limit run:"), rule.top < limit, begun.isEmpty {
          state.policyRules?[name] = nil
        } else if rule.closed == nil {
          state.policyRules?[name]?.begun = begun.isEmpty ? nil : begun
        }
      }
    }
  }

  private static func isOfRun(_ key: String, _ kind: PolicyRule.Kind) -> Bool {
    kind == .limit && key.hasPrefix("run:")
  }

  private static func isInRange(
    _ rule: PolicyRule, _ signed: Signed, _ state: HelperState, _ now: Date
  ) -> Bool {
    switch rule.kind {
    case .limit:
      return signed.expiresAt <= now.millis + limitAhead
        && !(isOfRun(rule.key, rule.kind) && signed.expiresAt < now.millis - runLife)
    case .denial:
      // An older text of the same words is not about this refusal.
      return signed.expiresAt >= state.closedOnes?["denial \(rule.key)"]?.at ?? 0
    default:
      let known = (state.policyRules ?? [:]).filter {
        !$0.key.hasPrefix("limit ") && $0.value.epoch == signed.epoch
      }
      let newest = known.values.map(\.top).max() ?? 0
      let version = signed.revision ?? 0
      return version <= topVersion && version <= newest + versionLeap
    }
  }

  private struct Signed {
    let epoch: Int
    /// Grows with every change that the owner signs for one rule. Nil for a body that names no version of the policy.
    let revision: Int?
    let expiresAt: Int
    let digest: String
  }

  /// The same check as `signed-items.ts`: nil unless a key that counts here has signed exactly this rule.
  private static func signed(_ rule: PolicyRule, _ state: HelperState) -> Signed? {
    let s = rule.signed
    guard let key = try? AuthorityVerifier.key(s.keyId, state),
      verifySignature(s.body, s.signature, key.pub),
      let body = try? parseSignedBody(s.body, expected: [.policy, .limit, .proposal, .approval])
    else { return nil }
    func made(_ by: String, _ epoch: Int, _ revision: Int?, _ expiresAt: Int) -> Signed? {
      guard by == key.deviceId, epoch >= 0 else { return nil }
      return Signed(
        epoch: epoch, revision: revision, expiresAt: expiresAt, digest: sha256Hex(s.body))
    }
    switch body {
    case .owner(.limit(let b)):
      let name = b.runId.map { "\(b.limit):\($0)" } ?? b.limit
      guard rule.kind == .limit, name == rule.key, b.runId == nil || b.limit == "run",
        rule.value == .object(["ceilingMicro": .integer(Int64(b.ceilingMicro))])
      else { return nil }
      return made(b.deviceId, b.epoch, b.expiresAt, b.expiresAt)
    case .owner(.policy(let b)):
      guard let diff = rule.diff, b.diffDigest == sha256Hex(diff),
        rule.kind == .denial ? lifts(diff, rule, state) : says(diff, rule),
        b.policyVersion < topVersion
      else { return nil }
      return made(b.deviceId, b.epoch, b.policyVersion + 1, b.expiresAt)
    case .owner(.proposal(let b)):
      guard let diff = rule.diff, begins(diff, rule), b.diffDigest == sha256Hex(diff) else {
        return nil
      }
      return made(b.deviceId, b.epoch, nil, b.expiresAt)
    case .approval(let b):
      guard let diff = rule.diff, begins(diff, rule), rule.kind == .botPermission,
        let action = rule.action, action.tool == "bot_admin", action.operation == "create",
        action.payloadSha256 == sha256Hex(diff), b.digest == (try? actionDigest(action)),
        b.decision != .never
      else { return nil }
      return made(b.deviceId, b.epoch, nil, b.expiresAt)
    default: return nil
    }
  }

  /// A text without a version brings the setting of a skill, or the first rights of a new bot, and takes nothing away.
  private static func begins(_ diff: String, _ rule: PolicyRule) -> Bool {
    guard rule.value != .null, says(diff, rule) else { return false }
    if rule.kind == .thingSetting { return rule.key.hasPrefix("skill:") }
    let bot = rule.key.prefix { $0 != "." }
    return rule.kind == .botPermission && diff.utf8.starts(with: "A new bot: \(bot)\n".utf8)
  }

  /// Whether a line of the signed text takes this refusal back, in the words that the owner reads (`staging.ts`).
  private static func lifts(_ diff: String, _ rule: PolicyRule, _ state: HelperState) -> Bool {
    guard rule.value == .null else { return false }
    // One that is not known here holds nobody back here.
    guard let one = state.closedOnes?["denial \(rule.key)"]?.value else { return true }
    let begin = Array(
      ("No longer \"Never\": \(one.bot ?? "every bot") may ask again for "
        + "\(one.tool).\(one.operation) to ").utf8)
    let end = Array(" (loosens)".utf8)
    let gone = "someone whose details are gone (\(rule.key))"
    return diff.utf8.split(separator: 10, omittingEmptySubsequences: false).contains { line in
      guard line.count >= begin.count + end.count, line.starts(with: begin),
        Array(line).ends(with: end)
      else { return false }
      let whom = line.dropFirst(begin.count).dropLast(end.count)
      return whom.elementsEqual(gone.utf8)
        || sha256Hex(Data("\(rule.key)\n".utf8) + Data(whom)) == one.subjectSha256
    }
  }

  /// Whether a line of the signed text puts this rule in force. By bytes: Swift calls two spellings of one character
  /// equal, and a line break with a carriage return before it one character.
  private static func says(_ diff: String, _ rule: PolicyRule) -> Bool {
    guard rule.kind != .limit,
      let shown = rule.value == .null ? "not set" : try? canonicalJson(rule.value)
    else { return false }
    let begin = Array("\(rule.kind.rawValue) \(rule.key): ".utf8)
    let end = Array(" -> \(shown)".utf8)
    let loosens = Array(" (loosens)".utf8)
    return diff.utf8.split(separator: 10, omittingEmptySubsequences: false).contains { line in
      let said = Array(line).ends(with: loosens) ? line.dropLast(loosens.count) : line
      return said.starts(with: begin) && Array(said).ends(with: end)
    }
  }
}

extension Array where Element == UInt8 {
  fileprivate func ends(with other: [UInt8]) -> Bool {
    count >= other.count && self[(count - other.count)...].elementsEqual(other)
  }
}

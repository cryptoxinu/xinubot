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

  private let state: StateBox
  public init(state: StateBox) { self.state = state }

  public var known: PolicyKnown {
    let state = state.now
    return PolicyKnown(
      rules: (state.policyRules ?? [:]).sorted { $0.key < $1.key }.map { name, rule in
        let parts = name.split(separator: " ", maxSplits: 1, omittingEmptySubsequences: false)
        return KnownRule(
          kind: String(parts[0]), key: String(parts[1]), epoch: rule.epoch, revision: rule.revision,
          digest: rule.digest, removed: rule.removed)
      },
      grants: state.revokedGrants.sorted(),
      keys: state.keys.filter { $0.value.state == .retired }.keys.sorted(),
      devices: state.devices.filter(\.value.revoked).keys.sorted())
  }

  /// Checks the signature with the keys of this Mac, and remembers the rule when it is the newest.
  public func seen(_ rule: PolicyRule, now: Date) throws -> PolicyVerdict.Verdict {
    try state.change { state in
      guard let own = state.epoch, let signed = Self.signed(rule, state), signed.epoch >= own,
        signed.epoch <= max(own, Int(now.timeIntervalSince1970) + Self.epochSkew),
        !(Self.isOfRun(rule.key, rule.kind) && signed.expiresAt < now.millis - Self.runLife)
      else { return .refused }
      let name = "\(rule.kind.rawValue) \(rule.key)"
      let before = state.policyRules?[name]
      if before?.digest == signed.digest { return .current }
      let isSameEpoch = before?.epoch == signed.epoch
      let limit = now.millis - AuthorityVerifier.margin
      var begun = isSameEpoch ? (before?.begun ?? [:]).filter { $0.value > limit } : [:]
      var revision = signed.revision ?? 0
      if let before {
        guard signed.epoch >= before.epoch else { return .old }
        if isSameEpoch {
          if signed.revision == nil {
            guard begun[signed.digest] == nil, signed.expiresAt > limit else { return .old }
            revision = before.revision
          } else {
            guard revision > before.revision else { return .old }
          }
        }
      }
      if signed.revision == nil { begun[signed.digest] = signed.expiresAt }
      state.policyRules = state.policyRules ?? [:]
      state.policyRules?[name] = .init(
        epoch: signed.epoch, revision: revision, digest: signed.digest,
        removed: rule.value == .null, begun: begun.isEmpty ? nil : begun)
      return .current
    }
  }

  /// Forgets the raises of runs that are long over. The health check calls it.
  public func prune(now: Date) throws {
    let limit = now.millis - Self.runLife
    try state.change { state in
      state.policyRules = state.policyRules?.filter { name, rule in
        !name.hasPrefix("limit run:") || rule.revision >= limit
      }
    }
  }

  private static func isOfRun(_ key: String, _ kind: PolicyRule.Kind) -> Bool {
    kind == .limit && key.hasPrefix("run:")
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
      guard let diff = rule.diff, says(diff, rule), b.diffDigest == sha256Hex(diff) else {
        return nil
      }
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

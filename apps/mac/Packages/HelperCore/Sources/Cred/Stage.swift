import CryptoKit
import Foundation
import Synchronization
import XinuProtocol
import XinuSigning
import XinuVaultBox

/// Logins on their way from a device of the owner into one page (R-490): in this memory for two minutes, and nowhere
/// else. Every end overwrites the values. Nothing here says a value or names one in an error.
final class LoginStages: Sendable {
  static let seconds: Double = 120
  /// From when it was given out: until the owner has typed a code, or the vault has taken it in.
  static let secondsAfter: Double = 300
  static let most = 4
  static let largest = 1024
  /// A code is mistyped easily, and the site itself counts the tries.
  static let mostCodes = 3

  struct Stage {
    let device: String
    let account: String
    let space: String
    let address: String
    let attempt: String
    let from: StageBeginParams.From
    let fields: [LoginField]
    fileprivate(set) var until: Date
    fileprivate(set) var values: [LoginField: SecretBytes] = [:]
    fileprivate(set) var token: String?
    /// Given out, and signed to be kept.
    fileprivate(set) var isToKeep = false
    fileprivate(set) var kept: (op: String, sealed: VaultSealed)?
  }

  /// Which signature gave out which login, so that the code of the same sign-in needs none of its own.
  private struct Given {
    let fill: OwnerSiteFill
    let until: Date
    var codes = 0
  }
  private struct Now {
    var stages: [StageId: Stage] = [:]
    /// By the digest of the signed body.
    var given: [String: Given] = [:]
  }

  private let now = Mutex(Now())
  private let clock: any HostClock

  init(clock: any HostClock) { self.clock = clock }

  func begin(_ p: StageBeginParams) throws -> StageId {
    guard !p.fields.isEmpty, Set(p.fields).count == p.fields.count,
      p.fields.contains(.code) == (p.from == .code), p.from != .code || p.fields.count == 1
    else { throw HelperFailure(.invalidArgument, "a stage is for a login or for a code") }
    let id = Self.random(16)
    try change { now in
      // A second one for the account takes the place of the first. A code comes beside the login that it belongs to.
      now.stages = now.stages.filter {
        $0.value.account != p.account || ($0.value.from == .code) != (p.from == .code)
      }
      guard now.stages.count < Self.most else {
        throw HelperFailure(.conflict, "too many sign-ins are under way")
      }
      now.stages[id] = Stage(
        device: p.deviceId, account: p.account, space: p.space, address: p.address,
        attempt: p.attempt, from: p.from, fields: p.fields, until: later(Self.seconds))
    }
    wipeAfter(Self.seconds)
    return id
  }

  func put(_ id: StageId, _ field: LoginField, _ value: [UInt8]) throws {
    // A value that did not come whole ends it: the owner types it again, into a new one.
    try orDrop(id) { now in
      guard var stage = now.stages[id] else { throw Self.gone }
      guard stage.token == nil, stage.fields.contains(field),
        (1...Self.largest).contains(value.count)
      else { throw HelperFailure(.invalidArgument, "the stage does not take this") }
      stage.values[field] = SecretBytes(copying: value)
      now.stages[id] = stage
    }
  }

  func seal(_ id: StageId) throws -> String {
    try change { now in
      guard let stage = now.stages[id] else { throw Self.gone }
      if let token = stage.token { return token }
      guard stage.values.count == stage.fields.count else {
        throw HelperFailure(.conflict, "a field is missing")
      }
      let token = Self.random(32)
      now.stages[id]?.token = token
      return token
    }
  }

  /// Gives it out, once. Whatever does not fit ends it.
  func release(_ id: StageId, _ signed: OwnerSigned, _ state: HelperState) throws -> StageReleased {
    try orDrop(id) { now in
      guard var stage = now.stages[id] else { throw Self.gone }
      let name = sha256Hex(signed.body)
      let given = stage.from == .code ? now.given[name] : nil
      let fill = try given?.fill ?? SiteFill.check(signed, state, now: clock.now())
      guard fill.deviceId == stage.device, fill.account == stage.account,
        fill.address == stage.address, fill.attempt == stage.attempt
      else { throw Self.mismatch }
      // Whole, or nothing: a stage that was not sealed may still wait for a field.
      guard let token = stage.token else { throw Self.mismatch }
      if stage.from == .code {
        guard let given, given.codes < Self.mostCodes else { throw Self.mismatch }
        // Whoever signed may have been sent away since.
        try SiteFill.check(signed, state)
        now.given[name]?.codes += 1
      } else {
        guard fill.token == token else { throw Self.mismatch }
        now.given[name] = Given(fill: fill, until: later(Self.secondsAfter))
      }
      let fields = try stage.fields.map { field in
        guard let value = stage.values[field] else { throw Self.mismatch }
        return StageValue(name: field, value: try value.text())
      }
      if stage.from != .code, fill.keep {
        stage.isToKeep = true
        stage.until = later(Self.secondsAfter)
        now.stages[id] = stage
        wipeAfter(Self.secondsAfter)
      } else {
        now.stages[id] = nil
      }
      return StageReleased(fields: fields)
    }
  }

  /// What the vault takes in: only what was given out, and what the owner signed to be kept.
  func toKeep(_ id: StageId) throws -> Stage {
    try change { now in
      guard let stage = now.stages[id], stage.isToKeep else { throw Self.gone }
      return stage
    }
  }

  /// The first answer stays the answer, also when two asked at once, and it is for the operation that got it.
  func kept(_ id: StageId, _ op: String, _ sealed: VaultSealed) throws -> VaultSealed {
    try change { now in
      guard let stage = now.stages[id] else { throw Self.gone }
      if let kept = stage.kept {
        guard kept.op == op else { throw HelperFailure(.conflict, "it was kept already") }
        return kept.sealed
      }
      now.stages[id]?.kept = (op, sealed)
      return sealed
    }
  }

  func drop(_ id: StageId) { now.withLock { $0.stages[id] = nil } }
  func dropAll() { now.withLock { $0 = Now() } }

  var count: Int { now.withLock { $0.stages.count } }

  // MARK: Time

  private func later(_ seconds: Double) -> Date { clock.now().addingTimeInterval(seconds) }

  private func change<T: Sendable>(_ work: (inout Now) throws -> T) throws -> T {
    try now.withLock { now in
      sweep(&now)
      return try work(&now)
    }
  }

  /// What was given out and waits to be kept is over for everything else: it gives nothing, and it stays.
  private func orDrop<T: Sendable>(_ id: StageId, _ work: (inout Now) throws -> T) throws -> T {
    try change { now in
      if now.stages[id]?.isToKeep == true { throw Self.gone }
      do { return try work(&now) } catch {
        now.stages[id] = nil
        throw error
      }
    }
  }

  private func sweep(_ now: inout Now) {
    let time = clock.now()
    now.stages = now.stages.filter { $0.value.until > time }
    now.given = now.given.filter { $0.value.until > time }
  }

  private func wipeAfter(_ seconds: Double) {
    Task { [weak self, clock] in
      try? await clock.sleep(seconds: seconds)
      guard let self else { return }
      self.now.withLock { self.sweep(&$0) }
    }
  }

  private static let gone = HelperFailure(.notFound, "there is no such stage any more")
  private static let mismatch = HelperFailure(
    .approvalMismatch, "the signature is not for this stage")

  private static func random(_ count: Int) -> String {
    base64url(SymmetricKey(size: .init(bitCount: count * 8)).withUnsafeBytes { Data($0) })
  }
}

import CryptoKit
import Foundation
import Synchronization
import XinuProtocol
import XinuSigning
import XinuVaultBox

/// The key that the owner typed from paper. It opens the vault when no device of the owner is left (R-315). In memory
/// alone, for 30 minutes at most, and for one device.
final class VaultPaper: Sendable {
  static let patience: Double = 30 * 60
  private struct Held {
    let id = UUID()
    var key: P256.KeyAgreement.PrivateKey?
    /// The device that was let in, by its question. It gets the same answer again when the first was lost.
    var given: (ask: String, result: VaultLetInResult)?
    let since: SinceStart
  }
  private let held = Mutex<Held?>(nil)
  private let clock: any HostClock

  init(clock: any HostClock) { self.clock = clock }

  func hold(_ key: P256.KeyAgreement.PrivateKey?) {
    let next = key.map { Held(key: $0, since: clock.sinceStart()) }
    held.withLock { $0 = next }
    guard let id = next?.id else { return }
    Task { [weak self, clock] in
      try? await clock.sleep(seconds: Self.patience)
      self?.held.withLock { if $0?.id == id { $0 = nil } }
    }
  }

  /// A Mac that slept wakes up later than it said, so the time is looked at as well.
  private func live(_ held: inout Held?) -> Held? {
    guard let now = held else { return nil }
    let at = clock.sinceStart()
    if at.start != now.since.start || Double(at.seconds - now.since.seconds) >= Self.patience {
      held = nil
    }
    return held
  }

  var key: P256.KeyAgreement.PrivateKey? { held.withLock { live(&$0)?.key } }

  /// One device, and then the key is gone.
  func letIn(
    _ ask: String, _ open: (P256.KeyAgreement.PrivateKey) throws -> VaultLetInResult
  ) throws -> VaultLetInResult {
    try held.withLock { held in
      if let given = live(&held)?.given, given.ask == ask { return given.result }
      guard let key = held?.key else {
        throw HelperFailure(.needsDevice, "nobody has typed the key from paper")
      }
      let result = try open(key)
      held?.key = nil
      held?.given = (ask, result)
      return result
    }
  }
}

extension VaultSealer {
  /// What the owner typed from paper, or nil once it is not needed any more.
  public func hold(_ key: P256.KeyAgreement.PrivateKey?) { paper.hold(key) }

  /// The first device after the paper key was typed gets the owner's key (rule 31).
  func letIn(_ p: VaultLetInParams) throws -> VaultLetInResult {
    guard let asker = state.now.asker(p.ask) else {
      throw HelperFailure(.badSignature, "no device that approves asks here")
    }
    return try paper.letIn(p.ask.body) { key in
      let owner = try OwnerKey(p.wrap, for: p.ownerPub, with: key)
      if let here = try ownerKey(), base64url(here.x963Representation) != owner.pub {
        throw HelperFailure(.conflict, "this Mac holds another key of the owner")
      }
      let wrap = try owner.letIn(asker.deviceId, asker.vaultPub)
      // After a restore this Mac has none until now. The paper is as good as the signature of a device.
      try vault.write(Self.ownerName, bytes(ofBase64url: owner.pub)!)
      return .init(ownerPub: owner.pub, let: wrap)
    }
  }

  /// Whether the paper that is held opens the vault: the owner's key, and with it an item that is made up for this (rule
  /// 29).
  public func opens(_ kept: VaultPaperResult) throws {
    guard let key = paper.key else {
      throw HelperFailure(.needsDevice, "nobody has typed the key from paper")
    }
    guard let pub = kept.ownerPub else { return }
    guard let wrap = kept.wrap, let to = Self.point(pub) else {
      throw HelperFailure(.needsDevice, "the vault has no way in for the key from paper yet")
    }
    let owner = try OwnerKey(wrap, for: pub, with: key)
    let item = try example(for: to)
    _ = try owner.open(item)
  }

  private func example(for owner: P256.KeyAgreement.PublicKey) throws -> VaultEnvelope {
    let key = SymmetricKey(size: .bits256)
    let field = VaultFieldBytes(name: "text", secret: true, value: .init(copying: "made up".utf8))
    let names = [VaultFieldName(name: field.name, secret: field.secret)]
    var e = VaultEnvelope(
      installation: try ownInstallation(), item: "itm_" + String(repeating: "0", count: 26),
      version: 1, space: "personal", kind: .note, fields: names, sealed: "")
    let header = VaultBox.header(e)
    e.sealed = try VaultBox.seal([field], key, header)
    e.owner = try VaultBox.wrap(key, to: owner, header)
    return e
  }
}

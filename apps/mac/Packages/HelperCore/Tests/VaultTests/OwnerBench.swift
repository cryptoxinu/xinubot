import CryptoKit
import Foundation
import HelperTestSupport
import Testing
import XinuProtocol
import XinuSigning
import XinuVaultBox

@testable import HelperCore

/// The helper with a phone that was paired here, and that phone with the owner's key.
struct OwnerBench {
  let host = SoftwareHostKey()
  let signer = SoftwareHostSigner()
  let vault = MemoryVault()
  let clock: TestClock
  let phone = TestDevice("A")
  let owner = OwnerKey()
  let state: StateBox
  let sealer: VaultSealer
  let item = "itm_" + String(repeating: "0", count: 26)

  /// `in`: the state and the clock of a host that a test has already.
  init(in host: (state: StateBox, clock: TestClock)? = nil) throws {
    clock = host?.clock ?? TestClock()
    state = try host?.state ?? StateBox(storage: MemoryStorage())
    sealer = VaultSealer(
      host: self.host, vault: vault, state: state, clock: clock, signer: signer)
    let phone = phone
    try state.change { state in
      state.epoch = 7
      state.devices[phone.id] = .init(name: "a", kind: "phone", signPub: phone.signPub)
      state.keys[phone.approveId] = .init(
        deviceId: phone.id, pub: phone.approvePub, state: .active, way: .host)
    }
  }

  var hostPub: String { get throws { base64url(try host.publicKey().x963Representation) } }
  var later: Int { clock.now().millis + 60_000 }

  func sign(_ body: some Encodable, by key: P256.Signing.PrivateKey? = nil) throws -> OwnerSigned {
    let text = try canonicalJson(body)
    return .init(
      body: text, keyId: phone.approveId, signature: try signature(text, key ?? phone.approve))
  }
  func setupBody(_ pub: String? = nil, nonce: String = "n-setup", epoch: Int = 7)
    -> OwnerVaultSetup
  {
    .init(
      expiresAt: later, epoch: epoch, deviceId: phone.id, nonce: nonce, ownerPub: pub ?? owner.pub,
      wraps: [.init(deviceId: phone.id, vaultPub: "", wrap: "", proof: "")])
  }
  @discardableResult
  func setUp(_ owner: OwnerSigned) async throws -> VaultKeysResult {
    try fromJSON(
      VaultKeysResult.self,
      try await sealer.handle(.vaultSetup, try jsonValue(VaultSetupParams(owner: owner))))
  }
  /// For the owner's key as the daemon knows it, unless the test names another.
  func seal(
    _ value: String = "made-Up-9", known: [VaultKnown] = [], for ownerPub: String? = nil,
    held: Bool = false
  ) async throws -> VaultSealed {
    let field = JSONValue.object([
      "name": .string("password"), "secret": .bool(true), "value": .string(value),
    ])
    let one: JSONObject = [
      "item": .string(item), "kind": .string("wifi"), "fields": .array([field]),
      "said": .array([.string(value)]), "known": try jsonValue(known), "held": .bool(held),
    ]
    let answer = try await sealer.handle(
      .vaultSeal,
      .object([
        "op": .string("op-1"), "space": .string("personal"), "items": .array([.object(one)]),
        "ownerPub": .string(ownerPub ?? owner.pub),
      ]))
    return try #require(try fromJSON(VaultSealResult.self, answer).items.first)
  }
  func choiceBody(
    _ choice: OwnerVaultChoice.Choice, _ scope: VaultScope, wrap: String? = nil, version: Int = 1,
    nonce: String = "n-1", count: Int? = nil
  ) -> OwnerVaultChoice {
    .init(
      expiresAt: later, epoch: 7, deviceId: phone.id, nonce: nonce, item: item, version: version,
      count: count ?? next, choice: choice, places: scope.places, everyBot: scope.everyBot,
      bots: scope.bots,
      limit: scope.limit, hostWrap: wrap)
  }
  /// The number that the next choice for the item has.
  var next: Int { state.now.chosen(item).count + 1 }
  func choose(
    _ choice: VaultChoice, _ scope: VaultScope, _ owner: OwnerSigned? = nil,
    envelope: VaultEnvelope? = nil, open: [VaultSettleItem] = [], count: Int? = nil
  ) async throws -> VaultChooseResult {
    let signed = try owner.map {
      try JSONDecoder().decode(OwnerVaultChoice.self, from: Data($0.body.utf8)).count
    }
    let params = VaultChooseParams(
      item: item, choice: choice, count: count ?? signed ?? next, scope: scope, owner: owner,
      envelope: envelope, open: open)
    return try fromJSON(
      VaultChooseResult.self, try await sealer.handle(.vaultChoose, try jsonValue(params)))
  }
  func opens(_ e: VaultEnvelope, _ wrap: VaultWrap) -> String? {
    let header = VaultBox.header(e)
    guard let key = try? VaultBox.unwrap(wrap, with: host, header) else { return nil }
    return try? VaultBox.open(e, key).first?.value.text()
  }

  /// Any method of the vault, as the daemon calls it.
  func call<T: Decodable>(
    _ method: HelperMethod, _ params: some Encodable, as type: T.Type = T.self
  ) async throws -> T {
    try fromJSON(T.self, try await sealer.handle(method, try jsonValue(params)))
  }
  func ask(
    _ device: TestDevice? = nil, vaultPub: String, epoch: Int = 7,
    by key: P256.Signing.PrivateKey? = nil
  ) throws -> VaultWord {
    let device = device ?? phone
    let body = try canonicalJson(VaultAsk(deviceId: device.id, vaultPub: vaultPub, epoch: epoch))
    return .init(body: body, signature: try signature(body, key ?? device.sign))
  }
}

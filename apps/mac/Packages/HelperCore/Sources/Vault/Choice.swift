import CryptoKit
import Foundation
import XinuProtocol
import XinuSigning
import XinuVaultBox

extension HelperState {
  /// What the owner chose for an item, as this Mac holds it. Without one it is "Ask me".
  public struct VaultChosen: Codable, Sendable, Equatable {
    public var choice: VaultChoice
    /// What "Always" covers.
    public var scope: VaultScope?
    /// The digest of the signed body that it came with.
    public var digest: String?
  }
  public func chosen(_ item: String) -> VaultChosen { vaultChosen?[item] ?? .init(choice: .ask) }
}

extension VaultChoice {
  fileprivate var rank: Int {
    switch self {
    case .never: 0
    case .ask: 1
    // A word that this build does not know is more than any that it does.
    case .always: 2
    default: 3
    }
  }
}

extension VaultScope {
  /// Whether everything that this covers is covered by the other one too.
  func isWithin(_ other: VaultScope) -> Bool {
    let bots = other.everyBot || (!everyBot && Set(self.bots).isSubset(of: other.bots))
    return bots && places.allSatisfy(other.places.contains) && isLimitWithin(other.limit)
  }
  private func isLimitWithin(_ other: CardLimit?) -> Bool {
    guard let other else { return true }
    guard let limit, limit.currency == other.currency else { return false }
    let isLess = { (mine: Int?, theirs: Int?) in theirs.map { (mine ?? .max) <= $0 } ?? true }
    let shops = other.shops.map { Set(limit.shops ?? []).isSubset(of: $0) && limit.shops != nil }
    return isLess(limit.perPurchase, other.perPurchase) && isLess(limit.perMonth, other.perMonth)
      && shops ?? true
  }
}

extension VaultSealer {
  /// The owner's choice for one item (R-316). What lets a bot do more needs their signature, which is checked here. What
  /// lets it do less holds here before the answer, and the item then has a new key that this Mac cannot open.
  func choose(_ p: VaultChooseParams) throws -> VaultChooseResult {
    if p.choice == .always, let owner = p.owner { return try always(p, owner) }
    try state.change { state in
      if let owner = p.owner {
        _ = try signed(p, owner, &state)
        return
      }
      let old = state.chosen(p.item)
      let isNarrower =
        p.choice.rank < old.choice.rank
        || (p.choice == old.choice
          && (p.choice != .always
            || p.scope.isWithin(old.scope ?? .init(places: [], everyBot: false, bots: []))))
      guard isNarrower else {
        throw HelperFailure(.needsApproval, "this lets a bot do more, so the owner signs it")
      }
      state.vaultChosen = state.vaultChosen ?? [:]
      state.vaultChosen?[p.item] =
        p.choice == .always
        ? .init(choice: .always, scope: p.scope, digest: old.digest) : .init(choice: p.choice)
    }
    guard p.choice != .always, let owner = try ownerKey() else { return .init(items: []) }
    return .init(items: try settle(p.open, for: owner))
  }

  /// The wrap in the signed body must open just this version, or the choice would hold for something else.
  private func always(_ p: VaultChooseParams, _ owner: OwnerSigned) throws -> VaultChooseResult {
    var wrap: VaultWrap?
    try state.change { state in
      let body = try signed(p, owner, &state)
      guard let e = p.envelope, e.item == body.item, e.version == body.version, e.owner != nil,
        e.installation == (try ownInstallation()), let text = body.hostWrap
      else { throw HelperFailure(.approvalMismatch, "the permission is not for this item") }
      let given = try VaultWrap(text, for: base64url(try host.publicKey().x963Representation))
      let header = VaultBox.header(e)
      _ = try VaultBox.open(e, try VaultBox.unwrap(given, with: host, header))
      wrap = given
    }
    return .init(hostWrap: wrap, items: [])
  }

  /// The signed choice, which is recorded with it. A repeat changes nothing.
  private func signed(
    _ p: VaultChooseParams, _ owner: OwnerSigned, _ state: inout HelperState
  ) throws -> OwnerVaultChoice {
    let signature = try VaultSignature(owner, .vaultChoice, state)
    let scope = { (b: OwnerVaultChoice) in
      VaultScope(places: b.places, everyBot: b.everyBot, bots: b.bots, limit: b.limit)
    }
    guard case .vaultChoice(let body) = signature.body, body.item == p.item,
      body.choice.rawValue == p.choice.rawValue, scope(body) == p.scope
    else { throw HelperFailure(.approvalMismatch, "another choice was signed") }
    if state.chosen(p.item).digest == signature.digest { return body }
    try signature.use(&state, now: clock.now())
    state.vaultChosen = state.vaultChosen ?? [:]
    state.vaultChosen?[p.item] = .init(
      choice: p.choice, scope: p.choice == .always ? p.scope : nil, digest: signature.digest)
    return body
  }

  /// Without a choice an item is at "Ask me", so nothing has to be remembered.
  func forgetChoice(_ item: String) throws {
    guard state.now.vaultChosen?[item] != nil else { return }
    try state.change { $0.vaultChosen?[item] = nil }
  }
}

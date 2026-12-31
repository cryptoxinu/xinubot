import Foundation
import XinuPlatform
import XinuProtocol
import XinuSecurity
import XinuSigning
import XinuVaultBox
import XinuVerify

/// A yes to one use of an item (L82). This device wraps the item's key for the key that Xinu Host made for just this act,
/// and for no other one, whoever names it.
extension VaultDesk {
  struct Release: Sendable {
    let item: VaultItem
    let wrap: VaultWrap
    let gesture: any OwnerGesture
    /// The choice for the uses after this one, which is not signed yet.
    let always: OwnerBody?
  }

  func allow(
    _ approval: VerifiedApproval, always: VaultWish?, reason: String
  ) async throws -> Release {
    guard let use = approval.vault else { throw GateError.notOffered }
    let offer = try offer(for: use, approval.digest)
    // What stands on the sheet is what the list says, and `opened` compares the list with the seal.
    guard let item = item(use.item), item.version == use.version, item.kind == use.kind,
      item.title == use.title, item.hint == use.hint
    else { throw VaultProblem.changed }
    // Never the key that the daemon names, as in `choose`.
    let hostPub = always == nil ? nil : try await heard().said.hostPub
    let (wrap, hostWrap, gesture) = try await opened(item, .openAndSign, reason: reason) {
      owner, sealed, gesture in
      try Self.compare(try owner.open(sealed.envelope), with: item)
      return (
        try owner.release(sealed.envelope, for: offer),
        try hostPub.map { try owner.hostWrap(of: sealed.envelope, for: $0) }, gesture
      )
    }
    return Release(
      item: item, wrap: wrap, gesture: gesture,
      always: always.map { body($0, item, hostWrap: hostWrap) })
  }

  /// The offer as Xinu Host has signed it, for this very act.
  private func offer(for use: VaultUseShown, _ digest: Sha256) throws -> VaultOffer {
    guard let hostSignPub = workspace?.hostSignPub else { throw VaultProblem.unproven }
    guard let word = use.offer, verifySignature(word.body, word.signature, hostSignPub),
      let offer = try? parseCanonical(word.body, as: VaultOffer.self, whole: true),
      offer.item == use.item, offer.version == use.version, offer.digest == digest
    else { throw VaultProblem.notTheMac }
    guard Date(millis: offer.until) > now else { throw GateError.expired }
    return offer
  }

  /// "Always at" this place, for the bots that may use the item now. Nil when the line would say less than is signed: the
  /// item belongs to other places too, or bots may use it without a question already. One that belongs nowhere yet gets
  /// this place. A message to a person has other words each time, so the owner sees each one. A card gets the shop and two
  /// sums with it, and none where something is charged again or was asked for by somebody else (R-706).
  public func alwaysWish(for approval: VerifiedApproval) -> VaultWish? {
    guard let use = approval.vault, let item = item(use.item), item.choice == .ask,
      item.closing != true, item.places.isEmpty || item.places == [use.place]
    else { return nil }
    if case .person = use.place { return nil }
    var wish = VaultWish(of: item)
    wish.choice = .always
    wish.places = [use.place]
    guard item.kind == .card else { return wish }
    guard case .site(let shop) = use.place,
      let payment = vaultUse(approval.content.target)?.payment,
      payment.once != true, let limit = CardLimit(for: payment, at: shop.origin)
    else { return nil }
    wish.limit = limit
    return wish
  }
}

extension CardLimit {
  /// This sum rounded up to the next ten for one purchase, and three times that for a month.
  init?(for payment: Payment, at shop: String) {
    let ten = 10 * Self.unit(payment.currency)
    guard payment.total > 0, payment.total <= 100_000 * ten else { return nil }
    let one = (payment.total + ten - 1) / ten * ten
    self.init(perPurchase: one, perMonth: 3 * one, currency: payment.currency, shops: [shop])
  }

  /// How many of the smallest unit make one.
  public static func unit(_ currency: String) -> Int {
    let formatter = NumberFormatter()
    formatter.numberStyle = .currency
    formatter.currencyCode = currency
    return (0..<formatter.maximumFractionDigits).reduce(1) { all, _ in all * 10 }
  }
}

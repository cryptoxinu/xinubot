import CryptoKit
import Foundation
import Synchronization
import XinuProtocol
import XinuSigning
import XinuVaultBox

/// What left the vault, and what may leave it next (R-316). In memory alone: a restart of the helper ends every offer,
/// and whoever asked begins once more.
final class VaultReleases: Sendable {
  /// So long an approval is good, and so long the code of a sign-in goes with its password.
  static let seconds: Double = 300
  /// So long the values of a run are held to be looked for in what it reads.
  static let runSeconds: Double = 24 * 60 * 60
  static let mostOffers = 100
  static let mostCodes = 3

  private struct Offer {
    let item: String
    let version: Int
    let key: P256.KeyAgreement.PrivateKey
    let until: Date
  }
  private struct Seed {
    let code: OneTimeCode
    let run: String
    let until: Date
    var given = 0
  }
  struct Given: Sendable {
    let title: String
    let value: SecretBytes
  }
  private struct Run {
    var given: [Given] = []
    var until: Date
  }
  private struct Now {
    var offers: [String: Offer] = [:]
    var seeds: [String: Seed] = [:]
    var runs: [String: Run] = [:]
  }

  private let now = Mutex(Now())
  private let clock: any HostClock

  init(clock: any HostClock) { self.clock = clock }

  /// A key for one act. The same act has the same one for as long as it is good.
  func offer(_ digest: String, item: String, version: Int) throws -> (
    pub: P256.KeyAgreement.PublicKey, until: Date
  ) {
    try change { now in
      if let old = now.offers[digest], old.item == item, old.version == version {
        return (old.key.publicKey, old.until)
      }
      guard now.offers.count < Self.mostOffers else {
        throw HelperFailure(.conflict, "too many uses of the vault wait for an answer")
      }
      let made = Offer(
        item: item, version: version, key: .init(), until: later(Self.seconds))
      now.offers[digest] = made
      return (made.key.publicKey, made.until)
    }
  }

  /// The private half, once.
  func take(_ digest: String, item: String, version: Int) throws -> P256.KeyAgreement.PrivateKey {
    try change { now in
      guard let offer = now.offers.removeValue(forKey: digest), offer.item == item,
        offer.version == version
      else { throw HelperFailure(.approvalExpired, "this use has to be asked for anew") }
      return offer.key
    }
  }

  func gave(_ values: [Given], to run: String) {
    change { now in
      let old = now.runs[run]?.given ?? []
      now.runs[run] = Run(given: old + values, until: later(Self.runSeconds))
    }
  }
  /// What a run was given. Nil: nothing that is known here, so nobody can say what a text of it holds.
  func given(to run: String) -> [Given]? { change { $0.runs[run]?.given } }

  func hold(_ code: OneTimeCode, for digest: String, run: String) {
    change { $0.seeds[digest] = Seed(code: code, run: run, until: later(Self.seconds)) }
  }
  /// The code of the sign-in whose password has just left.
  func code(for digest: String, run: String) throws -> String {
    let text = try change { now in
      guard var seed = now.seeds[digest], seed.run == run, seed.given < Self.mostCodes else {
        throw HelperFailure(.notFound, "there is no code for this sign-in")
      }
      seed.given += 1
      now.seeds[digest] = seed
      return try seed.code.digits(at: clock.now())
    }
    gave([.init(title: "code", value: SecretBytes(copying: text.utf8))], to: run)
    return text
  }

  func end(_ run: String) {
    change { now in
      now.runs[run] = nil
      now.seeds = now.seeds.filter { $0.value.run != run }
    }
  }
  /// The owner took the choice back, or the item is gone: what waits for it is over.
  func forget(_ item: String) {
    change { now in now.offers = now.offers.filter { $0.value.item != item } }
  }

  private func later(_ seconds: Double) -> Date { clock.now().addingTimeInterval(seconds) }
  private func change<T: Sendable>(_ work: (inout Now) throws -> T) rethrows -> T {
    try now.withLock { now in
      let time = clock.now()
      now.offers = now.offers.filter { $0.value.until > time }
      now.seeds = now.seeds.filter { $0.value.until > time }
      now.runs = now.runs.filter { $0.value.until > time }
      return try work(&now)
    }
  }
}

extension VaultSealer {
  /// The public half for one act on one version, signed with the key of this Mac: a device wraps the item's key for
  /// nothing else, so whoever stands between the two cannot put a key of their own there (R-327).
  func offer(_ p: VaultOfferParams) throws -> VaultOfferResult {
    guard let signer else {
      throw HelperFailure(.unsupported, "Xinu Host has no key of its own to sign with")
    }
    guard p.digest.utf8.count == 64 else {
      throw HelperFailure(.invalidArgument, "this is no digest of an action")
    }
    try mayLeave(p.item)
    let (pub, until) = try releases.offer(p.digest, item: p.item, version: p.version)
    let body = try canonicalJson(
      VaultOffer(
        item: p.item, version: p.version, digest: p.digest,
        pub: base64url(pub.x963Representation), until: until.millis))
    return .init(offer: VaultWord(body: body, signature: try signer.sign(body)))
  }

  /// The one way in which a value leaves the vault for a bot. Everything is checked against what this Mac holds itself:
  /// the owner's choice and the keys of their devices. What the daemon says of its database counts for nothing.
  func release(_ p: VaultReleaseParams) throws -> VaultReleaseResult {
    guard let payload = Data(base64Encoded: p.payload) else {
      throw HelperFailure(.invalidArgument, "the payload is not base64")
    }
    let e = p.envelope
    let use = try fromJSON(VaultUseTarget.self, .object(p.content.target))
    guard use.item == e.item, use.version == e.version, p.content.space == e.space else {
      throw HelperFailure(.approvalMismatch, "the permission is for another item")
    }
    // A login is typed into a page by the tool that signs in, a card by the one that pays, and everything else is given by
    // the tool of the vault: what the owner read beside the button belongs to one of the three.
    let isPaid = [p.content.tool, p.content.operation] == Self.pays
    guard Self.isWell(use.place),
      (isPaid || p.content.tool == "sign_in") == Self.isSite(use.place)
    else { throw Self.wrongPlace }
    // A card is paid with at the checkout alone (R-324), nothing else is, and nobody has read what is only held.
    guard (e.kind == .card) == isPaid, isPaid == (use.payment != nil), e.held != true else {
      throw Self.wrongPlace
    }
    if let payment = use.payment {
      guard payment.total > 0, payment.currency.utf8.count == 3, !payment.intent.isEmpty else {
        throw HelperFailure(.invalidArgument, "the payment names no sum")
      }
    }
    let wanted = Set(use.fields)
    // The seed of a code is computed with here, and never given out. No shop asks for the PIN of a card.
    guard !wanted.isEmpty, wanted.count == use.fields.count, !wanted.contains("seed"),
      !(e.kind == .card && wanted.contains("pin")),
      wanted.isSubset(of: e.fields.map(\.name))
    else { throw HelperFailure(.invalidArgument, "the item has no such field") }
    // What opens a whole file goes to a person whom the owner has named, with nothing beside it (R-728).
    guard !wanted.contains("file") || (wanted.count == 1 && Self.isPerson(use.place)) else {
      throw Self.wrongPlace
    }
    // Reading aloud is an act of its own, and gives a value to a model alone (R-728).
    guard ([p.content.tool, p.content.operation] == Self.reads) == Self.isReader(use.place) else {
      throw Self.wrongPlace
    }
    try mayLeave(e.item)

    let key = try p.authority.map { try approved(p, $0, payload, use) } ?? always(p, use)
    let fields = try VaultBox.open(e, key)
    let given = fields.filter { wanted.contains($0.name) }
    releases.gave(
      given.filter(\.secret).map { .init(title: e.title ?? e.kind.rawValue, value: $0.value) },
      to: p.run)
    // The work goes on after a restart of this program: it is looked for again, and nothing comes out.
    if p.hold == true { return .init(fields: []) }
    if e.kind == .login, let seed = fields.first(where: { $0.name == "seed" }),
      let code = OneTimeCode(try seed.value.text())
    {
      releases.hold(code, for: try digest(p.content), run: p.run)
    }
    return .init(fields: try given.map { .init(name: $0.name, value: try $0.value.text()) })
  }

  private static func isWell(_ place: VaultPlace) -> Bool {
    switch place {
    case .site(let its): Origin.fault(its.origin) == nil
    case .service(let its):
      Origin.fault(its.origin) == nil && its.origin.hasPrefix("https://") && !its.field.isEmpty
    case .command(let its): !its.prefix.isEmpty
    case .person(let its): !its.account.isEmpty && !its.handle.isEmpty
    case .document(let its): !its.name.isEmpty
    case .reader(let its): !its.provider.isEmpty
    }
  }
  private static func isPerson(_ place: VaultPlace) -> Bool {
    if case .person = place { true } else { false }
  }
  private static func isReader(_ place: VaultPlace) -> Bool {
    if case .reader = place { true } else { false }
  }
  private static func isSite(_ place: VaultPlace) -> Bool {
    if case .site = place { true } else { false }
  }
  /// Whether the owner signed for this very place. Where the sign-in of a site begins is no part of it.
  private static func isSame(_ a: VaultPlace, _ b: VaultPlace) -> Bool {
    switch (a, b) {
    case (.site(let one), .site(let other)): one.origin == other.origin
    // What the owner calls it can change, and it stays the same one.
    case (.reader(let one), .reader(let other)): one.provider == other.provider
    default: a == b
    }
  }

  /// The one operation that pays.
  private static let pays = ["buy", "checkout"]
  /// The one that has a model read a value aloud.
  private static let reads = ["vault", "read"]
  private static func isShop(_ place: VaultPlace, in shops: [String]) -> Bool {
    if case .site(let its) = place { shops.contains(its.origin) } else { false }
  }
  /// The sum of one purchase. What was paid in the month before it is in the daemon's database alone, so the daemon
  /// holds that limit. Without a sum the owner has signed for any amount.
  private static func isWithin(_ payment: Payment, _ limit: CardLimit?) -> Bool {
    guard payment.once != true else { return false }
    guard let limit, let most = [limit.perPurchase, limit.perMonth].compactMap({ $0 }).min()
    else { return true }
    return limit.currency == payment.currency && payment.total <= most
  }

  private static let wrongPlace = HelperFailure(
    .policyBlocked, "this does not go there", details: ["reason": .string("wrong_place")])
  private static let asks = HelperFailure(
    .needsApproval, "the owner is asked for this use", details: ["reason": .string("ask")])

  private func digest(_ content: ActionContent) throws -> String {
    guard let digest = try? actionDigest(content) else {
      throw HelperFailure(.approvalMismatch, "the content has no digest")
    }
    return digest
  }

  private func mayLeave(_ item: String) throws {
    let chosen = state.now.chosen(item)
    guard chosen.gone != true else {
      throw HelperFailure(.notFound, "this was removed from the vault")
    }
    guard chosen.choice != .never else {
      throw HelperFailure(
        .policyBlocked, "the owner lets no bot use this", details: ["reason": .string("never")])
    }
  }

  /// "Ask me": the owner's approval of this very act, and the item's key that their device has wrapped for it. This Mac
  /// has no other way to open the item.
  private func approved(
    _ p: VaultReleaseParams, _ authority: SignedAuthority, _ payload: Data, _ use: VaultUseTarget
  ) throws -> SymmetricKey {
    guard authority.kind == .approval, let wrap = p.wrap else { throw Self.asks }
    let verifier = AuthorityVerifier(state: state)
    let (tool, operation) = (p.content.tool, p.content.operation)
    guard
      [["sign_in", "sign_in"], ["vault", "use"], Self.reads, Self.pays].contains([tool, operation])
    else {
      throw HelperFailure(.approvalMismatch, "the permission is for another operation")
    }
    let proof = try verifier.verify(
      .init(content: p.content, payload: payload, authority: authority),
      for: .init(namespace: "vault", tool: tool, operation: operation) { _, _ in nil },
      now: clock.now())
    guard proof.expiresAt <= clock.now().millis + Int(VaultReleases.seconds * 1000) else {
      throw HelperFailure(.approvalMismatch, "an approval for the vault is good for 5 minutes")
    }
    // Used up first: whatever goes wrong after it, the same approval opens nothing a second time.
    try verifier.commitUse(proof)
    let digest = try digest(p.content)
    let mine = try releases.take(digest, item: use.item, version: use.version)
    return try VaultBox.unwrap(
      wrap, with: mine, VaultBox.releaseHeader(p.envelope, digest: digest))
  }

  /// "Always": only for a run that comes from the owner, at a place and for the bots that they signed for.
  private func always(_ p: VaultReleaseParams, _ use: VaultUseTarget) throws -> SymmetricKey {
    let chosen = state.now.chosen(p.envelope.item)
    guard chosen.choice == .always, let scope = chosen.scope, p.origin == .owner,
      let wrap = p.hostWrap
    else { throw Self.asks }
    let shops = use.payment == nil ? nil : scope.limit?.shops
    let isKnown =
      shops.map { Self.isShop(use.place, in: $0) }
      ?? scope.places.contains { Self.isSame($0, use.place) }
    guard isKnown else {
      throw HelperFailure(
        .needsApproval, "this place is new for the item", details: ["reason": .string("new_place")])
    }
    guard scope.everyBot || Set([p.content.bot, p.root]).isSubset(of: scope.bots) else {
      throw HelperFailure(
        .needsApproval, "the owner has not named this bot",
        details: ["reason": .string("not_for_this_bot")])
    }
    if let payment = use.payment, !Self.isWithin(payment, scope.limit) {
      throw HelperFailure(
        .needsApproval, "this is not within what the owner signed for this card",
        details: ["reason": .string("limit")])
    }
    return try VaultBox.unwrap(wrap, with: host, VaultBox.header(p.envelope))
  }
}

/// A code from its seed (RFC 6238).
struct OneTimeCode: Sendable {
  private enum Hash { case sha1, sha256, sha512 }
  private let secret: SecretBytes
  private var hash = Hash.sha1
  private var length = 6
  private var period = 30

  /// The seed as a site shows it, or the whole address of its picture. Nil: it is neither.
  init?(_ text: String) {
    var seed = text
    if let link = URLComponents(string: text), link.scheme?.lowercased() == "otpauth" {
      guard link.host?.lowercased() == "totp" else { return nil }
      let named = { (name: String) in link.queryItems?.first { $0.name.lowercased() == name }?.value
      }
      seed = named("secret") ?? ""
      switch named("algorithm")?.uppercased() {
      case nil, "SHA1": hash = .sha1
      case "SHA256": hash = .sha256
      case "SHA512": hash = .sha512
      default: return nil
      }
      length = named("digits").flatMap(Int.init) ?? 6
      period = named("period").flatMap(Int.init) ?? 30
    }
    guard (6...8).contains(length), (1...300).contains(period), let bytes = Self.base32(seed) else {
      return nil
    }
    secret = SecretBytes(copying: bytes)
  }

  func digits(at time: Date) throws -> String {
    let count = UInt64(max(0, time.timeIntervalSince1970)) / UInt64(period)
    let message = withUnsafeBytes(of: count.bigEndian) { Data($0) }
    let key = SymmetricKey(data: secret.bytes)
    let mac: [UInt8] =
      switch hash {
      case .sha1: Array(HMAC<Insecure.SHA1>.authenticationCode(for: message, using: key))
      case .sha256: Array(HMAC<SHA256>.authenticationCode(for: message, using: key))
      case .sha512: Array(HMAC<SHA512>.authenticationCode(for: message, using: key))
      }
    let at = Int(mac[mac.count - 1] & 15)
    let part = mac[at..<at + 4].reduce(UInt32(0)) { $0 << 8 | UInt32($1) } & 0x7fff_ffff
    let limit = (0..<length).reduce(UInt32(1)) { n, _ in n * 10 }
    let text = String(part % limit)
    return String(repeating: "0", count: length - text.count) + text
  }

  private static func base32(_ text: String) -> [UInt8]? {
    var (out, held, bits): ([UInt8], UInt32, Int) = ([], 0, 0)
    for c in text.uppercased().utf8 where ![0x20, 0x2d, 0x3d].contains(c) {
      let value: UInt8
      switch c {
      case 0x41...0x5a: value = c - 0x41
      case 0x32...0x37: value = c - 0x32 + 26
      default: return nil
      }
      held = (held << 5 | UInt32(value)) & 0xfff
      bits += 5
      if bits >= 8 {
        bits -= 8
        out.append(UInt8(truncatingIfNeeded: held >> UInt32(bits)))
      }
    }
    return out.count >= 10 ? out : nil
  }
}

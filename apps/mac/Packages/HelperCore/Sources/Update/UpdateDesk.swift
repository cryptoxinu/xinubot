import Darwin
import Foundation
import Synchronization
import XinuProtocol
import XinuSigning

/// An update as the daemon asks for it (`system.update`). The daemon is never believed: the signature of the owner is
/// checked here against the keys that were enrolled here, and the build by the program that puts it in place (SEC-291).
public final class UpdateDesk: Sendable {
  /// What happens once the daemon has its answer: it has to end first, as its files are about to change.
  public enum Change: Sendable, Equatable {
    /// `until`: the end of the night that it was signed for. Nil: the owner wants it now.
    case place(digest: String, until: Int? = nil)
    case back(version: String)
    /// The newer build once more, while this one waits for the owner.
    case again(version: String)
  }
  public struct Parts: Sendable {
    public var state: StateBox
    public var placer: any Placing
    public var clock: any HostClock
    /// The version and the identifier of this app, and where releases of it lie.
    public var version: String
    public var bundleId: String
    public var repository: String
    /// `update/staging` in the data folder.
    public var staging: URL
    /// `try/build` in the data folder, and who lays the app of a release there that is only tried.
    public var tryBuild: URL?
    public var layer: (any TryLaying)?
    /// Whether macOS starts Xinu Host at login. Only then does anything start it after a change of builds (R-542).
    public var startsAtLogin: @Sendable () async -> Bool
    /// On the computer of another person the operator puts the build in place, and the owner only agrees to it (R-254).
    public var isHosted: Bool
    public var macos: @Sendable () -> OperatingSystemVersion
    public init(
      state: StateBox, placer: any Placing, clock: any HostClock, version: String, bundleId: String,
      repository: String, staging: URL, tryBuild: URL? = nil, layer: (any TryLaying)? = nil,
      startsAtLogin: @escaping @Sendable () async -> Bool, isHosted: Bool = false,
      macos: @escaping @Sendable () -> OperatingSystemVersion = {
        ProcessInfo.processInfo.operatingSystemVersion
      }
    ) {
      self.state = state
      self.placer = placer
      self.clock = clock
      self.version = version
      self.bundleId = bundleId
      self.repository = repository
      self.staging = staging
      self.tryBuild = tryBuild
      self.layer = layer
      self.startsAtLogin = startsAtLogin
      self.isHosted = isHosted
      self.macos = macos
    }
  }

  /// How long after a signed way back the daemon may come with a higher epoch.
  static let returnLasts = 24 * 60 * 60 * 1000

  /// How long a word counts for the build that it names, while that is on its way here. The word itself lives for
  /// minutes; the digest in it does not change, however slow the line is.
  static let orderLasts = 24 * 60 * 60 * 1000

  private struct Order {
    let release: ReleaseEntry
    let keyId: String
    let until: Int
    /// The end of the night that it was given for. After it the word still counts, and nothing begins any more.
    let night: Int?
    /// Its image was checked and lies ready.
    var isReady = false
  }

  let parts: Parts
  /// The build that the owner has signed for. It is gone with this process: then the owner signs again.
  private let ordered = Mutex<Order?>(nil)
  private let onChange = Mutex<(@Sendable (Change) -> Void)?>(nil)

  public init(_ parts: Parts) { self.parts = parts }

  /// Who ends the daemon and changes the build.
  public func changes(_ take: @escaping @Sendable (Change) -> Void) {
    onChange.withLock { $0 = take }
  }

  func answer(_ method: HelperMethod, _ params: JSONValue) async throws -> JSONValue {
    do {
      if parts.isHosted,
        ![.systemUpdateState, .systemUpdateAgree, .systemUpdateForget].contains(method)
      {
        throw PlaceFault.updaterMissing
      }
      switch method {
      case .systemUpdateAgree: try agree(try fromJSON(UpdateAgreeParams.self, params).authority)
      case .systemUpdateState: return try jsonValue(try await seen())
      case .systemUpdateOrder:
        try await order(try fromJSON(UpdateOrderParams.self, params))
      case .systemUpdateVerify:
        try await verify(try fromJSON(UpdateBuildParams.self, params).digest)
      case .systemUpdateInstall:
        try await install(try fromJSON(UpdateBuildParams.self, params).digest)
      case .systemUpdateBack:
        try await back(try fromJSON(UpdateBackParams.self, params).authority)
      case .systemUpdateAgain: try await again()
      case .systemUpdateLay: try await lay(try fromJSON(UpdateLayParams.self, params).release)
      // "Not tonight". It takes something away and gives nothing, so it needs no signature.
      case .systemUpdateForget: ordered.withLock { $0 = nil }
      default: throw HelperFailure(.unsupported, "\(method.rawValue) is not in this build")
      }
    } catch let fault as PlaceFault {
      throw fault.failure
    }
    return .object(["ok": .bool(true)])
  }

  private func seen() async throws -> UpdateSeen {
    let now: Placement
    do {
      now = try await parts.placer.placement()
    } catch PlaceFault.updaterMissing {
      return UpdateSeen(state: .none, updater: false, repository: parts.repository)
    }
    // What was signed for tonight waits here, and the daemon has to know whether it still counts.
    let digest = ordered.withLock { $0?.release.sha256 }
    let waiting = digest.flatMap { (try? taken($0))?.release.sha256 }
    return UpdateSeen(
      state: UpdateSeen.State(rawValue: now.state.rawValue), updater: true,
      updaterVersion: now.updater, repository: parts.repository, from: now.from, to: now.to,
      reason: now.reason?.rawValue, previous: now.previous, again: now.again,
      ordered: waiting)
  }

  private func order(_ p: UpdateOrderParams) async throws {
    ordered.withLock { $0 = nil }
    // A Mac that cannot take it loses no signature.
    _ = try await parts.placer.placement()
    try await needsLogin()
    guard case .release(let body) = try owner(p.authority, .release) else {
      throw PlaceFault.notSigned
    }
    let r = p.release
    guard body.version == r.version, body.commit == r.commit, body.digest == r.sha256,
      r.bundleId == parts.bundleId
    else { throw PlaceFault.notSigned }
    try mayRun(r)
    let until = parts.clock.millis() + Self.orderLasts
    ordered.withLock {
      $0 = Order(release: r, keyId: p.authority.keyId, until: until, night: p.until)
    }
  }

  /// Kept for the status file, and only for this build. The operator's command checks that the image is the one named here.
  private func agree(_ authority: OwnerSigned) throws {
    guard parts.isHosted else {
      throw HelperFailure(.unsupported, "on this Mac an update is ordered, and not agreed to")
    }
    guard case .release(let body) = try owner(authority, .release) else {
      throw PlaceFault.notSigned
    }
    guard let new = ReleaseVersion(body.version),
      ReleaseVersion(parts.version).map({ $0 < new }) ?? false
    else { throw PlaceFault.notNewer }
    try parts.state.change {
      $0.agreed = .init(version: body.version, digest: body.digest, commit: body.commit)
    }
  }

  /// One that comes after this build, and that this macOS can start.
  private func mayRun(_ r: ReleaseEntry) throws {
    guard let new = ReleaseVersion(r.version),
      ReleaseVersion(parts.version).map({ $0 < new }) ?? false
    else { throw PlaceFault.notNewer }
    guard Self.runs(on: parts.macos(), r.minMacos) else { throw PlaceFault.oldMacos }
  }

  /// Nobody has signed for this one: it is put in no place, and only the sandbox of a try-out starts it (rule 48 of L95).
  private func lay(_ r: ReleaseEntry) async throws {
    guard let folder = parts.tryBuild, let layer = parts.layer else {
      throw HelperFailure(.unsupported, "this build tries no other one")
    }
    guard r.bundleId == parts.bundleId else { throw PlaceFault.wrongDigest }
    try mayRun(r)
    let image = try open(r.sha256, in: folder)
    defer { try? image.close() }
    try await layer.lay(r, image: image)
  }

  private func verify(_ digest: String) async throws {
    ordered.withLock { $0?.isReady = false }
    let release = try taken(digest).release
    let image = try open(release.sha256, in: parts.staging)
    defer { try? image.close() }
    try await parts.placer.stage(release, image: image)
    ordered.withLock { if $0?.release == release { $0?.isReady = true } }
  }

  private func install(_ digest: String) async throws {
    defer { ordered.withLock { $0 = nil } }
    let order = try taken(digest)
    guard order.isReady else { throw PlaceFault.notSigned }
    try await needsLogin()
    // The daemon has looked at the clock too, but the Mac may have slept since.
    try Self.stillNight(order.night, parts.clock)
    try begin(.place(digest: digest, until: order.night))
  }

  /// The order for this digest, while it counts and the one who gave it may give one.
  private func taken(_ digest: String) throws -> Order {
    let (now, state) = (parts.clock.millis(), parts.state.now)
    return try ordered.withLock { ordered in
      guard let order = ordered, order.release.sha256 == digest,
        (try? AuthorityVerifier.key(order.keyId, state)) != nil
      else { throw PlaceFault.notSigned }
      guard now < order.until else {
        ordered = nil
        throw PlaceFault.signatureLate
      }
      return order
    }
  }
  /// By the clock on the wall, which goes on while the Mac sleeps.
  public static func stillNight(_ until: Int?, _ clock: any HostClock) throws {
    if let until, clock.millis() >= until { throw PlaceFault.noQuiet }
  }
  private func needsLogin() async throws {
    guard await parts.startsAtLogin() else { throw PlaceFault.noLoginItem }
  }

  private func back(_ authority: OwnerSigned) async throws {
    let now = try await parts.placer.placement()
    guard case .rollback(let body) = try owner(authority, .rollback) else {
      throw PlaceFault.notSigned
    }
    let isHere = body.version == parts.version
    guard isHere || now.previous == body.version else { throw PlaceFault.noPrevious }
    if !isHere { try await needsLogin() }
    if body.dataFrom != nil {
      // The data of before comes back under a new epoch, and the owner has just signed for it.
      let until = parts.clock.millis() + Self.returnLasts
      try parts.state.change { $0.returnsUntil = until }
    }
    // It went back by itself, and only the data is left to go the same way.
    if !isHere { try begin(.back(version: body.version)) }
  }

  /// Both builds were signed for, both stay, and no data goes: so this needs no signature.
  private func again() async throws {
    guard let version = try await parts.placer.placement().again else {
      throw PlaceFault.noPrevious
    }
    try await needsLogin()
    try begin(.again(version: version))
  }

  private func begin(_ change: Change) throws {
    guard let take = onChange.withLock({ $0 }) else { throw PlaceFault.updaterMissing }
    take(change)
  }

  /// The body, when an active key of a device that is still here has signed it, for now, and for the first time.
  private func owner(_ signed: OwnerSigned, _ kind: SignedKind) throws -> OwnerBody {
    let now = parts.clock.millis()
    return try parts.state.change { state in
      guard let key = try? AuthorityVerifier.key(signed.keyId, state),
        verifySignature(signed.body, signed.signature, key.pub),
        case .owner(let body)? = try? parseSignedBody(signed.body, expected: [kind]),
        let about = Self.common(body), about.deviceId == key.deviceId
      else { throw PlaceFault.notSigned }
      let name = "\(signed.keyId) \(about.nonce)"
      guard about.epoch == state.epoch, state.used[name] == nil else { throw PlaceFault.notSigned }
      // It is the owner's, and nobody has done wrong.
      guard about.expiresAt > now else { throw PlaceFault.signatureLate }
      state.used[name] = .init(
        expiresAt: about.expiresAt, digest: sha256Hex(signed.body), operation: "update")
      return body
    }
  }
  private static func common(_ body: OwnerBody) -> (
    deviceId: String, epoch: Int, expiresAt: Int, nonce: String
  )? {
    switch body {
    case .release(let b): (b.deviceId, b.epoch, b.expiresAt, b.nonce)
    case .rollback(let b): (b.deviceId, b.epoch, b.expiresAt, b.nonce)
    default: nil
    }
  }

  /// The file that the daemon has fetched. It has no other name than its digest, and is no link.
  private func open(_ digest: String, in folder: URL) throws -> FileHandle {
    guard digest.utf8.count == 64,
      digest.utf8.allSatisfy({ (48...57).contains($0) || (97...102).contains($0) })
    else { throw PlaceFault.wrongDigest }
    let path = folder.appending(path: digest).path(percentEncoded: false)
    let file = Darwin.open(path, O_RDONLY | O_NOFOLLOW | O_CLOEXEC)
    var facts = stat()
    guard file >= 0 else { throw PlaceFault.wrongDigest }
    guard fstat(file, &facts) == 0, facts.st_mode & S_IFMT == S_IFREG else {
      Darwin.close(file)
      throw PlaceFault.wrongDigest
    }
    return FileHandle(fileDescriptor: file, closeOnDealloc: true)
  }

  static func runs(on mac: OperatingSystemVersion, _ least: String) -> Bool {
    let words = least.split(separator: ".", omittingEmptySubsequences: false).map { Int($0) }
    guard (1...3).contains(words.count), !words.contains(nil) else { return false }
    let needs = words.compactMap(\.self)
    let has = [mac.majorVersion, mac.minorVersion, mac.patchVersion]
    return !has.lexicographicallyPrecedes(needs + Array(repeating: 0, count: 3 - needs.count))
  }
}

extension HelperState {
  /// The daemon names another epoch than this Mac holds. After a way back that the owner signed a higher one is right,
  /// once.
  mutating func takeReturn(_ named: Int, now: Int) {
    guard let until = returnsUntil, let own = epoch, named != own else { return }
    if until > now, named > own { epoch = named }
    if until <= now || named > own { returnsUntil = nil }
  }
}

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
    case place(digest: String)
    case back(version: String)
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
    public var macos: @Sendable () -> OperatingSystemVersion
    public init(
      state: StateBox, placer: any Placing, clock: any HostClock, version: String, bundleId: String,
      repository: String, staging: URL,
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
      self.macos = macos
    }
  }

  /// How long after a signed way back the daemon may come with a higher epoch.
  static let returnLasts = 24 * 60 * 60 * 1000

  let parts: Parts
  /// The digest of the build that was signed for and is ready. It is gone with this process: then the owner signs again.
  private let cleared = Mutex<String?>(nil)
  private let onChange = Mutex<(@Sendable (Change) -> Void)?>(nil)

  public init(_ parts: Parts) { self.parts = parts }

  /// Who ends the daemon and changes the build.
  public func changes(_ take: @escaping @Sendable (Change) -> Void) {
    onChange.withLock { $0 = take }
  }

  func answer(_ method: HelperMethod, _ params: JSONValue) async throws -> JSONValue {
    do {
      switch method {
      case .systemUpdateState: return try jsonValue(try await seen())
      case .systemUpdateVerify:
        try await verify(try fromJSON(UpdateVerifyParams.self, params))
      case .systemUpdateInstall:
        try install(try fromJSON(UpdateInstallParams.self, params).digest)
      case .systemUpdateBack:
        try await back(try fromJSON(UpdateBackParams.self, params).authority)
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
    return UpdateSeen(
      state: UpdateSeen.State(rawValue: now.state.rawValue), updater: true,
      repository: parts.repository, from: now.from, to: now.to, reason: now.reason?.rawValue,
      previous: now.previous)
  }

  private func verify(_ p: UpdateVerifyParams) async throws {
    // A Mac that cannot take it loses no signature.
    _ = try await parts.placer.placement()
    cleared.withLock { $0 = nil }
    guard case .release(let body) = try owner(p.authority, .release) else {
      throw PlaceFault.notSigned
    }
    let r = p.release
    guard body.version == r.version, body.commit == r.commit, body.digest == r.sha256,
      r.bundleId == parts.bundleId
    else { throw PlaceFault.notSigned }
    guard let new = ReleaseVersion(r.version),
      ReleaseVersion(parts.version).map({ $0 < new }) ?? false
    else { throw PlaceFault.notNewer }
    guard Self.runs(on: parts.macos(), r.minMacos) else { throw PlaceFault.oldMacos }
    let image = try open(r.sha256)
    defer { try? image.close() }
    try await parts.placer.stage(r, image: image)
    cleared.withLock { $0 = r.sha256 }
  }

  private func install(_ digest: String) throws {
    let isCleared = cleared.withLock { cleared in
      defer { cleared = nil }
      return cleared == digest
    }
    guard isCleared else { throw PlaceFault.notSigned }
    try begin(.place(digest: digest))
  }

  private func back(_ authority: OwnerSigned) async throws {
    let now = try await parts.placer.placement()
    guard case .rollback(let body) = try owner(authority, .rollback) else {
      throw PlaceFault.notSigned
    }
    let isHere = body.version == parts.version
    guard isHere || now.previous == body.version else { throw PlaceFault.noPrevious }
    if body.dataFrom != nil {
      // The data of before comes back under a new epoch, and the owner has just signed for it.
      let until = parts.clock.millis() + Self.returnLasts
      try parts.state.change { $0.returnsUntil = until }
    }
    // It went back by itself, and only the data is left to go the same way.
    if !isHere { try begin(.back(version: body.version)) }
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
      guard about.epoch == state.epoch, about.expiresAt > now else { throw PlaceFault.notSigned }
      let name = "\(signed.keyId) \(about.nonce)"
      guard state.used[name] == nil else { throw PlaceFault.notSigned }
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
  private func open(_ digest: String) throws -> FileHandle {
    guard digest.utf8.count == 64,
      digest.utf8.allSatisfy({ (48...57).contains($0) || (97...102).contains($0) })
    else { throw PlaceFault.wrongDigest }
    let path = parts.staging.appending(path: digest).path(percentEncoded: false)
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

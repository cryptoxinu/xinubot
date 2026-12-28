import Foundation
import XinuProtocol

/// Why a build was not put in place, or did not stay. The daemon has the sentence for each (`release.ts`).
public enum PlaceFault: String, Error, Codable, Sendable {
  case badSignature = "bad_signature"
  case wrongDigest = "wrong_digest"
  case notNewer = "not_newer"
  case notSigned = "not_signed"
  case oldMacos = "macos_old"
  case updaterMissing = "updater_missing"
  case diskLow = "disk_low"
  case notPlaced = "not_placed"
  case notGood = "not_good"
  case power
  case running = "update_running"
  case noPrevious = "no_previous"
  case byHand = "by_hand"
  case signatureLate = "signature_late"
  case noLoginItem = "no_login_item"
  /// The night that it was signed for is over.
  case noQuiet = "no_quiet"
  /// The app was taken from its place, and nobody has put one there since.
  case gone

  public var failure: HelperFailure {
    let (code, text): (ErrorCode, String) =
      switch self {
      case .badSignature: (.badSignature, "the build is not signed as one of ours")
      case .wrongDigest: (.badSignature, "the build is not the one that was signed for")
      case .notNewer: (.conflict, "the build is not newer than the one that runs")
      case .notSigned: (.badSignature, "the owner did not sign for this")
      case .oldMacos: (.unsupported, "the build needs a newer macOS")
      case .updaterMissing: (.unsupported, "nothing on this Mac may put a build in place")
      case .diskLow: (.diskLow, "there is no room for the build")
      case .notPlaced: (.toolFailed, "the build could not be put in place")
      case .notGood: (.toolFailed, "the build did not come up")
      case .power: (.toolFailed, "the Mac went off in the middle")
      case .running: (.conflict, "an update is under way")
      case .noPrevious: (.notFound, "there is no build to go back to")
      case .byHand: (.conflict, "somebody has installed another build at the Mac")
      case .signatureLate: (.badSignature, "the signature came too late")
      case .noLoginItem: (.unsupported, "macOS does not start Xinu Host at login")
      case .noQuiet: (.conflict, "the night that this was signed for is over")
      case .gone: (.notFound, "somebody has taken the app away")
      }
    return HelperFailure(code, text, details: ["reason": .string(rawValue)])
  }
}

/// Where the change of builds stands.
public struct Placement: Codable, Sendable, Equatable {
  public enum State: String, Codable, Sendable {
    case none, staged, placing, watching, good
    /// The one before lies there again and is awaited.
    case returned
    /// Neither came up. The new one lies there, and the one before is tried again.
    case rescue
    case back
  }
  public var state: State
  public var from: String?
  public var to: String?
  public var reason: PlaceFault?
  /// The version of the build that lies there for the way back.
  public var previous: String?
  /// The version that lies in its place and has yet to say whether it is good.
  public var awaits: String?
  /// The newer version, which is still kept while the one before waits.
  public var again: String?
  /// The version of the program that says this. It changes only when an administrator installs it.
  public var updater: String?

  public init(
    _ state: State, from: String? = nil, to: String? = nil, reason: PlaceFault? = nil,
    previous: String? = nil, awaits: String? = nil, again: String? = nil,
    updater: String? = nil
  ) {
    self.state = state
    self.from = from
    self.to = to
    self.reason = reason
    self.previous = previous
    self.awaits = awaits
    self.again = again
    self.updater = updater
  }
}

/// The program that belongs to root and is the only one that changes which build lies in the Applications folder. Each
/// call throws a `PlaceFault`.
public protocol Placing: Sendable {
  func placement() async throws -> Placement
  /// Takes a copy of the image, checks it, and lays the app in it ready beside the one that runs.
  func stage(_ release: ReleaseEntry, image: FileHandle) async throws
  /// Puts the build with this digest in place, starts it, and goes back by itself unless it is called good.
  func place(_ digest: String) async throws
  func back(to version: String) async throws
  /// The newer build once more, while the one before lies there and waits. Both are kept.
  func again(_ version: String) async throws
  /// Xinu Host ends because somebody quits it. Until it is there again no time counts against it.
  func rests(_ version: String) async throws
  /// It works, so the time in which it has to say so begins again.
  func alive(_ version: String) async throws
  func good(_ version: String) async throws
  /// It does not come up, or came up once and does not any more. The other build is put in place while there is one.
  func failed(_ version: String, _ why: PlaceFault) async throws
}

/// Lays the app of a release that is only tried (R-569), checked as one that is put in place. It throws a `PlaceFault`.
public protocol TryLaying: Sendable {
  func lay(_ release: ReleaseEntry, image: FileHandle) async throws
}

/// A Mac on which no administrator has installed that program.
public struct NoPlacer: Placing {
  public init() {}
  public func placement() async throws -> Placement { throw PlaceFault.updaterMissing }
  public func stage(_ release: ReleaseEntry, image: FileHandle) async throws {
    throw PlaceFault.updaterMissing
  }
  public func place(_ digest: String) async throws { throw PlaceFault.updaterMissing }
  public func back(to version: String) async throws { throw PlaceFault.updaterMissing }
  public func again(_ version: String) async throws { throw PlaceFault.updaterMissing }
  public func rests(_ version: String) async throws { throw PlaceFault.updaterMissing }
  public func alive(_ version: String) async throws { throw PlaceFault.updaterMissing }
  public func good(_ version: String) async throws { throw PlaceFault.updaterMissing }
  public func failed(_ version: String, _ why: PlaceFault) async throws {
    throw PlaceFault.updaterMissing
  }
}

/// `1.4.0`, read as the daemon reads it (`versions.ts`): one to four numbers, and what is missing at the end is nought.
public struct ReleaseVersion: Comparable, Sendable {
  let parts: [Int]
  public init?(_ text: String) {
    let words = text.split(separator: ".", omittingEmptySubsequences: false)
    let isRight = { (word: Substring) in
      (1...9).contains(word.count) && word.utf8.allSatisfy { (48...57).contains($0) }
    }
    guard (1...4).contains(words.count), words.allSatisfy(isRight) else { return nil }
    parts = words.compactMap { Int($0) } + Array(repeating: 0, count: 4 - words.count)
  }
  public static func < (a: ReleaseVersion, b: ReleaseVersion) -> Bool {
    a.parts.lexicographicallyPrecedes(b.parts)
  }
}

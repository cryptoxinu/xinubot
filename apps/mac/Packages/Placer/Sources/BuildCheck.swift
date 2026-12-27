import Darwin
import Foundation
import HelperCore
import XinuProtocol

/// Says whether a build is one of ours. It throws a `PlaceFault` when it is not, or when nobody knows.
public protocol BuildChecking: Sendable {
  /// Before anything opens it.
  func image(_ image: URL) async throws
  func app(_ app: URL, _ release: ReleaseEntry, over runs: URL) async throws
}

/// The checks of `scripts/verify-release.sh`, with the tools of macOS: signed for release by this team, whole, notarised,
/// and the build that was signed for. The origin is checked by the daemon, against the attestation of the workflow.
public struct SystemBuildCheck: BuildChecking {
  let team: String
  let bundleId: String
  let commands: any CommandRunner

  /// Nil when a name could change the meaning of a rule.
  public init?(team: String, bundleId: String, commands: any CommandRunner) {
    let isPlain = { (text: String) in
      !text.isEmpty && text.utf8.allSatisfy { $0 == 45 || $0 == 46 || Self.isLetter($0) }
    }
    guard isPlain(team), isPlain(bundleId) else { return nil }
    self.team = team
    self.bundleId = bundleId
    self.commands = commands
  }
  private static func isLetter(_ c: UInt8) -> Bool {
    (48...57).contains(c) || (65...90).contains(c) || (97...122).contains(c)
  }

  private var ours: String {
    "anchor apple generic and certificate 1[field.1.2.840.113635.100.6.2.6] exists"
      + " and certificate leaf[field.1.2.840.113635.100.6.1.13] exists"
      + " and certificate leaf[subject.OU] = \"\(team)\""
  }

  public func image(_ image: URL) async throws {
    try await codesign("--verify", "--strict", "-R=\(ours)", path(image))
  }

  public func app(_ app: URL, _ release: ReleaseEntry, over runs: URL) async throws {
    try await codesign("--verify", "--strict", "--deep", path(app))
    try await codesign("--verify", "-R=\(ours) and identifier \"\(bundleId)\"", path(app))
    try await codesign("--verify", "--check-notarization", "-R=notarized", path(app))
    // From here on its own words count.
    guard release.bundleId == bundleId, text("CFBundleIdentifier", of: app) == bundleId,
      text("CFBundleShortVersionString", of: app) == release.version,
      text("CFBundleVersion", of: app) == String(release.build),
      text("LSMinimumSystemVersion", of: app) == release.minMacos
    else { throw PlaceFault.wrongDigest }
    // A build of the same number is another one, and an older one may have a fault that was mended since.
    guard let old = text("CFBundleVersion", of: runs).flatMap(Int.init), release.build > old else {
      throw PlaceFault.notNewer
    }
  }

  private func codesign(_ words: String...) async throws {
    guard await commands.run("/usr/bin/codesign", words)?.status == 0 else {
      throw PlaceFault.badSignature
    }
  }
}

/// Whether a start of Xinu Host can come through.
public enum StartReadiness: Sendable, Equatable {
  /// Nobody is logged in at the screen in that account. Nothing of it can run before that.
  case nobody
  /// Somebody is, and macOS does not know the job of Xinu Host there.
  case noJob
  /// The owner has switched it off, as Stop does. It starts again only by their own hand.
  case off
  case ready
}

/// Starts Xinu Host in the account of this installation.
public protocol Starting: Sendable {
  func readiness() async -> StartReadiness
  /// `ends`: the one that runs now is ended first.
  func start(ends: Bool) async -> Bool
}

public struct LaunchdStarter: Starting {
  let account: uid_t
  let label: String
  let app: String
  let commands: any CommandRunner
  public init(account: uid_t, label: String, app: String, commands: any CommandRunner) {
    self.account = account
    self.label = label
    self.app = app
    self.commands = commands
  }
  private func launchctl(_ words: String...) async -> Bool {
    await commands.run("/bin/launchctl", words)?.status == 0
  }
  /// What nobody can say counts as on: then the time goes on as if nobody had switched it off.
  private func isOff() async -> Bool {
    let answer = await commands.run("/bin/launchctl", ["print-disabled", "user/\(account)"])
    guard let answer, answer.status == 0 else { return false }
    return LaunchdWords.isDisabled(label, in: answer.output) == true
  }
  public func readiness() async -> StartReadiness {
    if await isOff() { return .off }
    if await launchctl("print", "gui/\(account)/\(label)") { return .ready }
    return await launchctl("print", "gui/\(account)") ? .noJob : .nobody
  }
  public func start(ends: Bool) async -> Bool {
    let job = "gui/\(account)/\(label)"
    if await launchctl("print", job) {
      return ends
        ? await launchctl("kickstart", "-k", job) : await launchctl("kickstart", job)
    }
    // Where macOS has dropped the job, the app is opened as its user would. It then asks for its job again.
    return await launchctl(
      "asuser", String(account), "/usr/bin/sudo", "-u", "#\(account)", "/usr/bin/open", "-g", app)
  }
}

/// Another one after each start of the Mac.
@Sendable func bootSession() -> String {
  var bytes = [UInt8](repeating: 0, count: 64)
  var size = bytes.count
  guard sysctlbyname("kern.bootsessionuuid", &bytes, &size, nil, 0) == 0 else { return "" }
  return String(decoding: bytes.prefix(size).prefix { $0 != 0 }, as: UTF8.self)
}

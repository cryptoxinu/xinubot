import DaemonHost
import Foundation
import HelperCore
import PermissionGuide

/// The names of this build, from the Info.plist that its signature seals.
struct HostConfig: Sendable, Equatable {
  static let applications = "/Applications"
  static let hostPath = "\(applications)/\(hostName)"
  static let hostName = "Xinu Host.app"
  /// The chat app of the same installation lies beside the copy of Xinu Host that runs.
  static func clientPath(beside host: String) -> String {
    (host as NSString).deletingLastPathComponent + "/Xinu Bot.app"
  }
  /// The job of launchd, in the app's `Contents/Library/LaunchAgents`.
  static let agentFile = "agent.plist"

  /// One in the home folder goes first. L17 starts the same one.
  static var browserPaths: [String] {
    [URL.homeDirectory.path(percentEncoded: false) + "/Applications", "/Applications"].map {
      $0.replacing("//", with: "/") + "/Google Chrome.app"
    }
  }

  let team: String
  let hostId: String
  let daemonId: String
  let clientId: String
  let agentLabel: String
  let offerService: String
  /// The program of root that puts a new build in place, and where releases lie (L86).
  let placeId: String
  let repository: String
  let version: String

  /// Another port, for a Mac on which the usual one is taken: `defaults write <id of the app> Port -int <number>`.
  var port: Int {
    let own = UserDefaults.standard.integer(forKey: "Port")
    return (1024...65_535).contains(own) ? own : HostAddress.usualPort
  }

  /// The name of this Mac on the private network, typed in Setup. It counts only where the client does not answer us.
  static var enteredName: String? {
    get { UserDefaults.standard.string(forKey: "Name") }
    set { UserDefaults.standard.set(newValue, forKey: "Name") }
  }

  /// What the window "Permissions" asked for, over a new start of the app. It gives nobody a right.
  static var guideMemory: GuideMemory {
    get {
      UserDefaults.standard.data(forKey: "PermissionGuide")
        .flatMap { try? JSONDecoder().decode(GuideMemory.self, from: $0) } ?? .init()
    }
    set {
      UserDefaults.standard.set(try? JSONEncoder().encode(newValue), forKey: "PermissionGuide")
    }
  }

  init?(_ info: [String: Any]) {
    let text = { (key: String) in info[key] as? String ?? "" }
    team = text("XinuTeam")
    hostId = text("CFBundleIdentifier")
    daemonId = text("XinuDaemonId")
    clientId = text("XinuClientId")
    agentLabel = text("XinuAgentLabel")
    offerService = text("XinuOfferService")
    placeId = text("XinuPlaceId")
    repository = text("XinuRepository")
    version = text("CFBundleShortVersionString")
    guard ![hostId, daemonId, clientId, agentLabel, offerService, placeId].contains("") else {
      return nil
    }
  }

  var host: SigningIdentity { .init(team: team, identifier: hostId) }
  var daemon: SigningIdentity { .init(team: team, identifier: daemonId) }
  var place: SigningIdentity { .init(team: team, identifier: placeId) }
  /// One for each installation, so that two on one Mac never share a journal.
  var placeService: String { "\(placeId).\(getuid())" }
  var client: SigningIdentity { .init(team: team, identifier: clientId) }
}

/// The app runs from its place and only as it was signed (rule 1).
enum StartGate {
  static func refusal(
    path: String, config: HostConfig?, code: any CodeChecking,
    files: (String) -> FileFacts? = fileFacts
  ) -> String? {
    if path != HostConfig.hostPath {
      guard let folder = secondFolder(path) else {
        return "Xinu Host runs only from the Applications folder. Move it there and open it again."
      }
      guard isRoots(files(folder)), isRoots(files(path)) else {
        return "This copy of Xinu Host is in a folder that others may change. Let an administrator "
          + "install it again."
      }
    }
    guard let config, code.isSigned(path, by: config.host) else {
      return "This copy of Xinu Host does not match its signature. Install it again."
    }
    return nil
  }

  /// The folder right below Applications that holds another copy, for a second installation on this Mac.
  private static func secondFolder(_ path: String) -> String? {
    let parts = path.split(separator: "/", omittingEmptySubsequences: false)
    guard parts.count == 4, !["", ".", ".."].contains(parts[2]),
      path == "\(HostConfig.applications)/\(parts[2])/\(HostConfig.hostName)"
    else { return nil }
    return "\(HostConfig.applications)/\(parts[2])"
  }

  /// Root put it there, and no other account can change or replace it.
  private static func isRoots(_ facts: FileFacts?) -> Bool {
    guard let facts else { return false }
    return facts.owner == 0 && facts.mode & 0o022 == 0 && !facts.hasExtraAccess && !facts.isLink
  }

  /// Before each start of the daemon: the app is whole, its runtime is ours, and every file has its digest (rule 2).
  static func isDaemonOurs(
    path: String, files: DaemonFiles, config: HostConfig, code: any CodeChecking
  ) -> Bool {
    code.isSigned(path, by: config.host) && code.isSigned(files.runtime, by: config.daemon)
      && files.areIntact()
  }
}

/// What keeps the app from beginning.
enum StartHold: Equatable {
  /// The Mac was not unlocked since its start.
  case locked
  /// The volume with the data is not open. After a start of the Mac this can take a minute.
  case volume(DataVolume.State)
  case damaged
  case other

  struct NoVolume: Error { let state: DataVolume.State }

  init(_ error: any Error) {
    switch error {
    case let error as NoVolume: self = .volume(error.state)
    case let failure as HelperFailure where failure.code == .hostLocked: self = .locked
    case let failure as HelperFailure where failure == StateBox.damaged: self = .damaged
    default: self = .other
    }
  }

  /// It can end while nobody is at this Mac.
  var isQuiet: Bool {
    switch self {
    case .locked, .volume: true
    case .damaged, .other: false
    }
  }

  var sentence: String {
    switch self {
    case .locked: "Xinu Host waits until this Mac is unlocked."
    case .volume(let state): state.sentence
    case .damaged:
      "The list of your devices and permissions in the Keychain is damaged. Xinu Bot was not started, because an "
        + "empty list would forget which devices you revoked."
    case .other: "Xinu Host cannot read its Keychain. It tries again."
    }
  }
}

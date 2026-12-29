import DaemonHost
import Foundation
import HelperCore
import Installations
import PermissionGuide
import ServiceManagement

/// The names of this build, from the Info.plist that its signature seals.
struct HostConfig: Sendable, Equatable {
  static let applications = "/Applications"
  static let hostPath = "\(applications)/\(hostName)"
  static let hostName = "Xinu Host.app"
  /// The chat app of the same installation lies beside the copy of Xinu Host that runs.
  static func clientPath(beside host: String) -> String {
    (host as NSString).deletingLastPathComponent + "/Xinu Bot.app"
  }
  /// This copy lies where the operator's command puts that of another person.
  static var isHostedCopy: Bool {
    let path = Bundle.main.bundleURL.path(percentEncoded: false)
    return StartGate.release(path.hasSuffix("/") ? String(path.dropLast()) : path) != nil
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
    files: (String) -> FileFacts? = fileFacts, real: (String) -> String? = realPath
  ) -> String? {
    if let release = Self.release(path) {
      // The path may lead over the link of the release that counts. What it leads to is looked at, folder by folder.
      guard let place = real(path), Self.release(place)?.generation == release.generation,
        release.folders(of: place).allSatisfy({ isRoots(files($0)) })
      else {
        return
          "This copy of Xinu Host is in a folder that others may change. Whoever runs this computer has to put it "
          + "in place again."
      }
    } else if path != HostConfig.hostPath {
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

  /// The copy of an installation on the computer of another person, where the operator's command puts it (R-254).
  struct Release {
    let generation: Int
    /// Each folder from that of the releases down to the app itself.
    func folders(of place: String) -> [String] {
      let root = HostPaths.standard.root
      let below = place.dropFirst(root.count).split(separator: "/")
      return [root] + below.indices.map { "\(root)/" + below[...$0].joined(separator: "/") }
    }
  }
  static func release(_ path: String) -> Release? {
    let start = "\(HostPaths.standard.root)/releases/"
    guard path.hasPrefix(start) else { return nil }
    let parts = path.dropFirst(start.count).split(
      separator: "/", omittingEmptySubsequences: false)
    guard parts.count == 3, let generation = Int(parts[0]), generation > 0,
      String(generation) == parts[0], !["", ".", ".."].contains(parts[1]),
      parts[2] == HostConfig.hostName
    else { return nil }
    return Release(generation: generation)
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

/// Without any link in it. Nil when nothing is there.
func realPath(_ path: String) -> String? {
  guard let real = realpath(path, nil) else { return nil }
  defer { free(real) }
  return String(cString: real)
}

/// What starts Xinu Host at login. In an installation on the computer of another person it is a job that the operator's
/// command has written, as macOS takes no login item from an app that lies where that one does.
struct LoginStart: Sendable {
  let label: String
  let isHosted: Bool
  let launchd: any Launchd

  func status() async -> SMAppService.Status {
    if isHosted { return await launchd.isLoaded(label) == false ? .notRegistered : .enabled }
    return SMAppService.agent(plistName: HostConfig.agentFile).status
  }
}

/// What keeps the app from beginning.
enum StartHold: Equatable {
  /// The Mac was not unlocked since its start.
  case locked
  /// The volume with the data is not open. After a start of the Mac this can take a minute.
  case volume(DataVolume.State)
  /// It belongs to another person than the computer, and its record is not the right one (R-242).
  case registry(RegistryFault)
  /// The operator has stopped it, or the computer needed the room.
  case rests(ThisInstallation.Rest)
  case damaged
  case other

  struct NoVolume: Error { let state: DataVolume.State }
  struct Resting: Error { let why: ThisInstallation.Rest }

  init(_ error: any Error) {
    switch error {
    case let error as NoVolume: self = .volume(error.state)
    case let fault as RegistryFault: self = .registry(fault)
    case let error as Resting: self = .rests(error.why)
    case let failure as HelperFailure where failure.code == .hostLocked: self = .locked
    case let failure as HelperFailure where failure == StateBox.damaged: self = .damaged
    default: self = .other
    }
  }

  /// It can end while nobody is at this Mac.
  var isQuiet: Bool {
    switch self {
    case .locked, .volume, .registry, .rests: true
    case .damaged, .other: false
    }
  }

  var sentence: String {
    switch self {
    case .locked: "Xinu Host waits until this Mac is unlocked."
    case .volume(let state): state.sentence
    case .registry(let fault): fault.sentence
    case .rests(let why): why.sentence
    case .damaged:
      "The list of your devices and permissions in the Keychain is damaged. Xinu Bot was not started, because an "
        + "empty list would forget which devices you revoked."
    case .other: "Xinu Host cannot read its Keychain. It tries again."
    }
  }
}

import DaemonHost
import Foundation
import HelperCore

/// The names of this build, from the Info.plist that its signature seals.
struct HostConfig: Sendable, Equatable {
  static let hostPath = "/Applications/Xinu Host.app"
  static let clientPath = "/Applications/Xinu Bot.app"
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

  init?(_ info: [String: Any]) {
    let text = { (key: String) in info[key] as? String ?? "" }
    team = text("XinuTeam")
    hostId = text("CFBundleIdentifier")
    daemonId = text("XinuDaemonId")
    clientId = text("XinuClientId")
    agentLabel = text("XinuAgentLabel")
    offerService = text("XinuOfferService")
    version = text("CFBundleShortVersionString")
    guard ![hostId, daemonId, clientId, agentLabel, offerService].contains("") else { return nil }
  }

  var host: SigningIdentity { .init(team: team, identifier: hostId) }
  var daemon: SigningIdentity { .init(team: team, identifier: daemonId) }
  var client: SigningIdentity { .init(team: team, identifier: clientId) }
}

/// The app runs from one place and only as it was signed (rule 1).
enum StartGate {
  static func refusal(path: String, config: HostConfig?, code: any CodeChecking) -> String? {
    guard path == HostConfig.hostPath else {
      return "Xinu Host runs only from the Applications folder. Move it there and open it again."
    }
    guard let config, code.isSigned(path, by: config.host) else {
      return "This copy of Xinu Host does not match its signature. Install it again."
    }
    return nil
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
  case damaged
  case other

  init(_ error: any Error) {
    switch error {
    case let failure as HelperFailure where failure.code == .hostLocked: self = .locked
    case let failure as HelperFailure where failure == StateBox.damaged: self = .damaged
    default: self = .other
    }
  }

  var sentence: String {
    switch self {
    case .locked: "Xinu Host waits until this Mac is unlocked."
    case .damaged:
      "The list of your devices and permissions in the Keychain is damaged. Xinu Bot was not started, because an "
        + "empty list would forget which devices you revoked."
    case .other: "Xinu Host cannot read its Keychain. It tries again."
    }
  }
}

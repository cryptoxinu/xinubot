import Foundation

/// Where the things of a host lie that carries an installation of another person (07-contracts, section 14). All of it
/// belongs to root. The operator's own installation has nothing in here and reads one file of it, `host.json`.
public struct HostPaths: Sendable, Equatable {
  /// The folder of the registry, the root of the volumes, the jobs of root and the homes. A test gives folders of its own.
  public let root: String
  public let volumes: String
  public let jobs: String
  public let homes: String

  public static let standard = HostPaths(
    root: "/Library/Application Support/XinuHost",
    volumes: "/Library/Application Support/XinuHome", jobs: "/Library/LaunchDaemons",
    homes: "/Users")

  public init(root: String, volumes: String, jobs: String, homes: String) {
    self.root = root
    self.volumes = volumes
    self.jobs = jobs
    self.homes = homes
  }

  public var registry: String { "\(root)/registry" }
  public func record(_ generation: Int) -> String { "\(registry)/\(generation).json" }
  public var acts: String { "\(root)/acts.jsonl" }
  public func drop(_ generation: Int) -> String { "\(root)/drop/\(generation)" }
  public func droppedActs(_ generation: Int) -> String { "\(drop(generation))/acts.jsonl" }
  public func level(_ generation: Int) -> String { "\(drop(generation))/level.json" }
  public func statusFolder(_ generation: Int) -> String { "\(root)/status/\(generation)" }
  public func status(_ generation: Int) -> String { "\(statusFolder(generation))/status.json" }
  public var warden: String { "\(root)/warden.json" }
  public var host: String { "\(root)/host.json" }
  public var heavyLock: String { "\(root)/heavy.lock" }
  /// What `add` is about to make, from before its first step to after its last.
  public var adding: String { "\(root)/adding.json" }
  public var hostLock: String { "\(root)/acts.lock" }
  public func releases(_ generation: Int) -> String { "\(root)/releases/\(generation)" }
  public func receipt(_ generation: Int) -> String { "\(root)/receipts/\(generation).txt" }

  /// Where the volume of an account opens, with the same names as `home-setup.sh` gives them: Xinu Host looks there.
  public func home(ofVolume account: String) -> String { "\(volumes)/\(account)" }
  public func data(_ account: String) -> String { "\(home(ofVolume: account))/data" }
  public func list(_ account: String) -> String { "\(home(ofVolume: account))/installed.txt" }
  public func key(_ account: String) -> String { "\(home(ofVolume: account))/volume.key" }
  public func opener(_ account: String) -> String { "\(home(ofVolume: account))/open-volume" }
  public func openerJob(_ account: String) -> String {
    "\(jobs)/\(Self.openerLabel(account)).plist"
  }
  public static func openerLabel(_ account: String) -> String {
    "local.xinubot.open-volume.\(account)"
  }
  public var wardenJob: String { "\(jobs)/\(Self.wardenLabel).plist" }
  public static let wardenLabel = "local.xinubot.warden"
}

/// The figures of R-246. They come from the measurement of the first host.
public enum Figures {
  public static let hosted = 1
  public static let diskGB = 30
  public static let peakMB = 3500
  public static let runs = 2
  /// What the operator's own takes with every part at its limit, and one heavy job of the host.
  public static let ownPeakMB = 3500
  public static let heavyMB = 1000
  public static let startDiskFloorGB = 100
  public static let homeLimitMB = 1000
  public static let measuredHours = 24
  public static let measurementDays = 30
  public static let amberMB = 9000
  public static let redMB = 7000
  public static let swapMB = 200
  public static let lowForMs = 3 * 60 * 1000
  public static let swapWindowMs = 10 * 60 * 1000
  public static let calmMs = 10 * 60 * 1000
  public static let overForMs = 30 * 1000
  public static let stopsThatSwitchOff = 3
  public static let stopWindowMs = 24 * 60 * 60 * 1000
  public static let stepMs = 5000
  public static let afterAskingMs = 3000

  /// What has to be free on the host for both at once.
  public static func reserveMB(peakMB: Int) -> Int { ownPeakMB + peakMB + heavyMB }
}

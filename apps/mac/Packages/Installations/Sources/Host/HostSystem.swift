import Foundation

public struct HostAccount: Sendable, Equatable {
  public var name: String
  public var uid: UInt32
  public var uuid: String
  public var home: String
  public var isAdmin: Bool
  public init(name: String, uid: UInt32, uuid: String, home: String, isAdmin: Bool) {
    self.name = name
    self.uid = uid
    self.uuid = uuid
    self.home = home
    self.isAdmin = isAdmin
  }
}

public struct HostVolume: Sendable, Equatable {
  public var name: String
  public var uuid: String
  public var usedGB: Int
  /// Nil while it is closed.
  public var openAt: String?
  public init(name: String, uuid: String, usedGB: Int, openAt: String?) {
    self.name = name
    self.uuid = uuid
    self.usedGB = usedGB
    self.openAt = openAt
  }
}

public struct HostProcess: Sendable, Equatable {
  public var pid: Int32
  public var memoryMB: Int
  /// Milliseconds of processor time since it began.
  public var cpuMs: Int
  /// Whether its program lies in the release folder of an installation or on its volume.
  public var isOfInstallation: Bool
  /// The app itself, which starts the rest.
  public var isHelper: Bool
  /// What keeps the account signed in. Without it only the operator can bring the installation back.
  public var isSession: Bool
  public init(
    pid: Int32, memoryMB: Int, cpuMs: Int, isOfInstallation: Bool = false, isHelper: Bool = false,
    isSession: Bool = false
  ) {
    self.pid = pid
    self.memoryMB = memoryMB
    self.cpuMs = cpuMs
    self.isOfInstallation = isOfInstallation
    self.isHelper = isHelper
    self.isSession = isSession
  }
}

public struct HostRoom: Sendable, Equatable {
  /// Free memory with the file cache.
  public var freeMB: Int
  /// Written to swap since the Mac started.
  public var swappedOutMB: Int
  public var freeDiskGB: Int
  public init(freeMB: Int, swappedOutMB: Int, freeDiskGB: Int) {
    self.freeMB = freeMB
    self.swappedOutMB = swappedOutMB
    self.freeDiskGB = freeDiskGB
  }
}

/// All that the command and the warden ask of macOS. An answer that could not be had is thrown and is never "there is none".
/// There is no way in here to a store, a log, a key or a screen of an installation (R-247).
public protocol HostSystem {
  func now() -> Int

  func account(named name: String) throws -> HostAccount?
  func accounts() throws -> [HostAccount]
  /// Asked every five seconds, so it starts no program. The same is true of `isOpen`, `isSignedIn`, `processes` and `room`.
  func account(uid: UInt32) throws -> HostAccount?
  /// A standard account outside of the group `staff`, with a home of mode 0700. The operator types its password.
  func makeAccount(named name: String, fullName: String) throws -> HostAccount
  func deleteAccount(_ account: HostAccount) throws

  func volumes() throws -> [HostVolume]
  /// Whether this volume, and no other, is open there.
  func isOpen(_ volumeUUID: String, at place: String) -> Bool
  /// Encrypted, with the secret from this file on its standard input, never as an argument.
  func makeVolume(named name: String, limitGB: Int, keyFile: String) throws -> HostVolume
  func makeKey(at path: String) throws
  /// Through the job of root that also opens it at each start of the Mac, and prepared for this account alone.
  func openVolume(_ volume: HostVolume, at place: String, for account: HostAccount, job: String)
    throws
  func deleteVolume(_ volume: HostVolume) throws
  func endJob(_ label: String) throws
  func startJob(_ path: String, label: String) throws

  func isSignedIn(_ uid: UInt32) throws -> Bool
  /// `releases`, `data`: the folders whose programs count as the installation's.
  func processes(of uid: UInt32, releases: String, data: String) throws -> [HostProcess]
  /// Asks each of them to end, or ends it. By its number, and only while it still belongs to this account.
  func end(_ pids: [Int32], of uid: UInt32, force: Bool)
  func startSession(_ account: HostAccount, job: String) throws
  /// Ends the app and takes its job out of the session, so that launchd does not start it again. `startSession` brings it back.
  func endSessionJob(_ account: HostAccount) throws
  func room() throws -> HostRoom
  func homeMB(_ account: HostAccount) throws -> Int

  /// The version and the digest of a build that is signed as this program itself is, notarised and whole (SEC-144).
  func check(build app: String) throws -> InstallationStatus.Ready
  /// Check a stopped installation without starting the bot or returning its credentials.
  func confirmPlacement(
    app: String, account: HostAccount, build: InstallationStatus.Ready, commit: String, checked: Int
  ) throws
  func copy(build app: String, to place: String) throws
  /// Whether nobody but root can change this app or put another in its place. What root starts has to lie in one like that.
  func isRootsAlone(app: String) throws -> Bool
  /// Root's own, and to be read by this account too.
  func letRead(_ account: String, _ path: String) throws
  /// A folder outside of the volume that this account may write.
  func give(_ account: HostAccount, folder path: String) throws
  /// The job that starts the app when this account signs in.
  func startAtSignIn(_ account: HostAccount, app: String) throws
  func forgetTraces(of account: HostAccount) throws
}

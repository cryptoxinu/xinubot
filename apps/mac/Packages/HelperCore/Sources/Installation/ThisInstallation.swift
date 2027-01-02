import Darwin.membership
import Foundation
import Installations
import Synchronization
import XinuProtocol

/// Whose computer this runs on, and what the two sides tell each other (07-contracts, section 14). Made once at a start,
/// after the record was found to be the right one; without a record it is the operator's own, or that of a Mac with one
/// owner, and then only the lock for heavy work and the notice of the host mean anything.
public final class ThisInstallation: Sendable {
  public let record: HostedRecord?
  private let paths: HostPaths
  private let lock: HeavyLock
  private struct Now {
    var held: HeavyLock.Held?
    var said: InstallationReport?
    var proofAt: Int?
    /// What the file says, but for the time.
    var written: InstallationStatus?
    /// The level and the acts as the daemon was last told of them.
    var told: Seen?
  }
  private struct Seen: Equatable {
    var level: Installations.HostLevel
    var acts: [ActsReader.Line]
  }
  private let now = Mutex(Now())

  public init(_ record: HostedRecord? = nil, paths: HostPaths = .standard) {
    self.record = record
    self.paths = paths
    lock = HeavyLock(paths)
  }
  public var isHosted: Bool { record != nil }

  /// Asked before any folder is made. The first start on a record stores which one it is, and from then on no other will
  /// do (R-242).
  public static func find(
    state: StateBox, user: uid_t = getuid(), volume: String?, paths: HostPaths = .standard
  ) throws -> ThisInstallation {
    guard let here = LocalAccount(user) else { throw RegistryFault.otherAccount }
    let standing = Registry(paths).standing(
      account: here.name, uuid: here.uuid, uid: user, volume: volume, bound: state.now.binding,
      marked: VolumeList.isHosted(here.name, paths))
    switch standing {
    case .own: return ThisInstallation(paths: paths)
    case .refused(let fault): throw fault
    case .hosted(let record):
      if state.now.binding == nil {
        let binding = Binding(generation: record.generation, volumeUUID: record.volumeUUID)
        try state.change { $0.binding = binding }
      }
      return ThisInstallation(record, paths: paths)
    }
  }

  /// Why it does not start now, though its record is right.
  public enum Rest: Sendable, Equatable {
    /// Until the operator starts it.
    case stopped(HostedRecord.Off.Why)
    /// For minutes: it had taken more than its part.
    case calms
    public var sentence: String {
      switch self {
      case .stopped(.operator): "Whoever runs this computer has stopped this Xinu Bot."
      case .stopped(.warden):
        "This Xinu Bot was stopped, because it took more than its part of the computer three times in a day. Whoever "
          + "runs the computer can start it again."
      case .calms:
        "This Xinu Bot had taken more than its part of the computer. It starts again in a few minutes."
      }
    }
  }
  public func rests(now at: Int) -> Rest? {
    guard let record else { return nil }
    if let off = record.off { return .stopped(off.why) }
    let until = LevelReader(paths, generation: record.generation).restsUntil(now: at)
    return until == nil ? nil : .calms
  }

  // MARK: What the daemon asks

  /// `version`: of the build that runs. One that the operator went back to has to put its own data back (R-254).
  func seen(version: String) -> HostedSeen? {
    record.map {
      let start = Journal.atStart(Journal.read(paths, $0.generation), version: version)
      var back: HostedBack?
      if case .putSnapshotBack(let from, let at) = start { back = HostedBack(from: from, at: at) }
      return HostedSeen(
        generation: $0.generation, operatorName: $0.operatorName,
        limits: HostedLimits(
          diskGB: $0.limits.diskGB, peakMB: $0.limits.peakMB, runs: $0.limits.runs),
        nightlyHour: $0.nightlyHour, back: back)
    }
  }

  /// Nobody but the warden of a shared host says anything else than green.
  func level(_ at: Int) -> Installations.HostLevel {
    record.map { LevelReader(paths, generation: $0.generation).read(now: at) } ?? .green
  }

  static let mostActs = 200
  func acts(after n: Int) -> [OperatorActLine] {
    lines(after: n).prefix(Self.mostActs).map {
      OperatorActLine(
        n: $0.n, kind: OperatorAct(rawValue: $0.kind), askedAt: $0.askedAt, appliedAt: $0.appliedAt)
    }
  }
  private func lines(after n: Int) -> [ActsReader.Line] {
    record.map { ActsReader(paths, generation: $0.generation).after(n) } ?? []
  }

  /// The one turn for heavy work on this host, for the operator's own installation as well.
  func heavy(_ on: Bool) -> HeavyAnswer.State {
    now.withLock { now in
      guard on else {
        now.held = nil
        return .free
      }
      if now.held != nil { return .held }
      switch lock.take() {
      case .absent: return .free
      case .taken: return .taken
      case .held(let held):
        now.held = held
        return .held
      }
    }
  }
  /// The daemon that held it has gone.
  func letGo() { now.withLock { $0.held = nil } }

  // MARK: What the operator reads

  func report(_ said: InstallationReport, at: Int? = nil) {
    now.withLock {
      $0.said = said
      $0.proofAt = said.ready == nil ? nil : at
    }
  }

  /// What only Xinu Host knows of it.
  public struct Here: Sendable {
    public var state: InstallationState
    public var version: String
    public var daemonKeyHash: String
    public var linkId: String?
    public var startedAt: Int
    /// The build that the owner's signature was checked for.
    public var agreed: HelperState.Agreed?
    public init(
      state: InstallationState, version: String, daemonKeyHash: String, linkId: String?,
      startedAt: Int, agreed: HelperState.Agreed?
    ) {
      self.state = state
      self.version = version
      self.daemonKeyHash = daemonKeyHash
      self.linkId = linkId
      self.startedAt = startedAt
      self.agreed = agreed
    }
  }

  /// Written at each change and every five minutes (R-247). It says nothing of the person.
  public func write(_ here: Here, at: Int) throws {
    guard let record else { return }
    let status = now.withLock { held in
      var next = status(here, held.said, at: at)
      if next.ready != nil { next.proofAt = held.proofAt }
      return next
    }
    let isDue = now.withLock { now in
      guard var last = now.written, at - last.at < StatusWriter.everyMs, at >= last.at else {
        return true
      }
      last.at = at
      return last != status
    }
    guard isDue else { return }
    try StatusWriter(paths, generation: record.generation).write(status)
    now.withLock { $0.written = status }
  }

  private func status(_ here: Here, _ said: InstallationReport?, at: Int) -> InstallationStatus {
    let state =
      if here.state != .running { here.state } else if said?.ended == true {
        // It is being removed, and every service was told: the operator's command waits for this word.
        InstallationState.stopped
      } else if said?.retire != nil { InstallationState.retiring } else { here.state }
    var status = InstallationStatus(
      at: at, state: state,
      appVersion: here.version, installId: said?.installId, daemonKeyHash: here.daemonKeyHash,
      linkId: here.linkId, startedAt: here.startedAt, actsWritten: said?.actsWritten ?? 0)
    status.carriedAt = said?.carriedAt
    status.fresh = said?.fresh
    status.restoredFrom = said?.restoredFrom
    // The daemon alone could name any build. The signature was checked here, and only for this one.
    if let agreed = here.agreed, said?.ready == agreed.digest {
      status.ready = .init(version: agreed.version, digest: agreed.digest)
      status.proofCommit = agreed.commit
    }
    if let retire = said?.retire,
      let choice = InstallationStatus.Retire.Choice(rawValue: retire.choice.rawValue)
    {
      status.retire = .init(choice: choice, set: retire.set)
    }
    return status
  }

  /// Whether the level or the acts are others than when the daemon was last told.
  public func hasNews(_ at: Int) -> Bool {
    guard isHosted else { return false }
    let seen = Seen(level: level(at), acts: lines(after: 0))
    return now.withLock { $0.told != seen }
  }
  public func wasTold(_ at: Int) {
    let seen = Seen(level: level(at), acts: lines(after: 0))
    now.withLock { $0.told = seen }
  }

  // MARK: The operator's own, beside another

  /// Nil on a host that carries nobody else.
  public func host(now at: Int) -> HostNotice? {
    isHosted ? nil : HostNotice.read(paths, now: at)
  }
}

/// The account that this runs as, by its number.
struct LocalAccount {
  let name: String
  let uuid: String
  init?(_ user: uid_t) {
    guard let entry = getpwuid(user) else { return nil }
    name = String(cString: entry.pointee.pw_name)
    var bytes = [UInt8](repeating: 0, count: 16)
    guard mbr_uid_to_uuid(user, &bytes) == 0 else { return nil }
    uuid = NSUUID(uuidBytes: bytes).uuidString
  }
}

extension RegistryFault {
  /// For the person at this Mac. Nothing was started, and nothing was changed.
  public var sentence: String {
    let why =
      switch self {
      case .missing: "its record is missing"
      case .unreadable: "its record cannot be read"
      case .doubled: "there is more than one record for it"
      case .otherAccount: "its record names another account"
      case .otherVolume: "its record names another volume"
      case .otherGeneration: "its record is not the one it was set up with"
      }
    return
      "This Xinu Bot is on the computer of another person, and \(why). It was not started, so that nothing is "
      + "written in the wrong place. Whoever runs this computer can see the list with “xinu-install list”."
  }
}

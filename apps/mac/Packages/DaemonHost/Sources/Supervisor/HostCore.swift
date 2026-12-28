import Foundation
import HelperCore
import Installations
import Synchronization
import XinuProtocol
import XinuSigning

public enum PauseAnswer: Sendable, Equatable {
  case paused
  /// The daemon did not answer in time. The menu then offers "Stop".
  case noAnswer
  case refused(String)
}

/// How Xinu Bot is, as far as this Mac can say. "Serving" rests on an answer that was just given.
public enum HostState: Sendable, Equatable {
  case stopping
  case stopped
  /// A Stop was asked for, and something may still run.
  case stopIncomplete
  case starting
  /// It puts a backup in place, which takes as long as it takes.
  case restoring
  case serving
  /// It runs, and does not answer.
  case silent
  case retrying
  case busy(HeldBy)
  case down(String)
  /// A restore stands still until its owner has said how it goes on.
  case waitsForOwner(String)
  case notOurs
}

extension HostState {
  /// One word of the list that the operator sees. Why something does not run is said at this Mac alone.
  var forOperator: InstallationState {
    switch self {
    case .serving: .running
    case .starting, .restoring, .retrying: .starting
    case .stopping, .stopped: .stopped
    case .busy, .waitsForOwner: .waiting
    case .silent, .down: .fault("daemon")
    case .stopIncomplete: .fault("helper")
    case .notOurs: .fault("posture")
    }
  }
}

/// The devices of this installation, as far as they are known now.
public struct HostDevices: Sendable, Equatable {
  public struct Device: Sendable, Equatable, Identifiable {
    public let id: String
    public let name: String
    public let canApprove: Bool
    /// It holds a key of the vault that is in force.
    public var opensVault = false
  }
  /// Nil when the daemon did not say.
  public var paired: [Device]?
  /// Revoked here, and the daemon has not said that it knows.
  public var pending: [Device]

  public init(paired: [Device]? = nil, pending: [Device]) {
    (self.paired, self.pending) = (paired, pending)
  }

  static let closesVault =
    "It is also the last device that opens your vault. After this you can no longer see what is locked in there, and "
    + "pairing it anew does not bring that back."

  /// What the owner reads before a device is revoked. With the last one that opens the vault goes more than the device.
  public func revocationWords(_ device: Device) -> String {
    let words =
      "It can no longer read, write or approve. To use it again you pair it anew. What it began goes on, but asks you "
      + "first from now on, also where you gave full access. To stop that too, open the talk in Xinu Bot."
    guard device.opensVault,
      paired?.contains(where: { $0.opensVault && $0.id != device.id }) != true
    else { return words }
    return words + " " + Self.closesVault
  }
}

/// One look: everything in it is of the same moment and the same daemon.
public struct HostView: Sendable {
  public var state: HostState
  /// The answer of the daemon that runs now. Nil when it gave none.
  public var status: DaemonStatus?
  /// The daemon that runs now answered at least once.
  public var hasAnswered = false
  public var inputs: HealthInputs
  /// Revoked here, and the daemon has not said that it knows. It is told apart from this look.
  public var pendingRevocations: Set<String> = []
  public var rows: [HealthRow] { healthRows(inputs) }
}

/// Everything behind the menu: the helper, the daemon it keeps running, and what the owner can do at the Mac.
public final class HostCore: Sendable {
  /// How long "Pause" waits before the menu offers "Stop".
  static let pausePatience: Double = 2

  public struct Parts: Sendable {
    public var service: HelperService
    public var monitor: HealthMonitor
    public var state: StateBox
    public var clock: any HostClock
    public var run: RunFolder
    public var table: any ProcessTable
    public var launchd: any Launchd
    public var launcher: any DaemonLaunching
    public var isOurs: @Sendable () -> Bool
    public var notices: any Notifying
    /// The jobs of launchd that a Stop turned off.
    public var labels: [String]
    public var restore: Restoring

    /// A restore that the daemon carries through, as its notes on the disk say.
    public struct Restoring: Sendable {
      var isUnderWay: @Sendable () -> Bool
      /// No version may be judged or changed. The way back of an update is a restore too, and is part of that.
      var holdsBuild: @Sendable () -> Bool
      var staysDown: @Sendable () -> String?
      var beforeStart: @Sendable () -> String?
      public init(
        isUnderWay: @escaping @Sendable () -> Bool = { false },
        holdsBuild: (@Sendable () -> Bool)? = nil,
        staysDown: @escaping @Sendable () -> String? = { nil },
        beforeStart: @escaping @Sendable () -> String? = { nil }
      ) {
        self.isUnderWay = isUnderWay
        self.holdsBuild = holdsBuild ?? isUnderWay
        self.staysDown = staysDown
        self.beforeStart = beforeStart
      }
    }
    /// The way in for the owner's devices.
    public var link: LinkKeeper?
    /// The program that speaks with the devices at home, and the network this Mac stands in.
    public var house: HouseKeeper?
    /// The programs that each speak with one device at home, for a connector.
    public var near: NearKeeper?
    public var network: NetworkWatch?
    /// The program that runs the bot's Mac. Its guest never outlives the daemon that asked for it.
    public var machine: MachineKeeper?

    public init(
      service: HelperService, monitor: HealthMonitor, state: StateBox, clock: any HostClock,
      run: RunFolder, table: any ProcessTable, launchd: any Launchd,
      launcher: any DaemonLaunching, isOurs: @escaping @Sendable () -> Bool,
      notices: any Notifying, labels: [String], restore: Restoring = .init(),
      link: LinkKeeper? = nil, house: HouseKeeper? = nil, near: NearKeeper? = nil,
      network: NetworkWatch? = nil, machine: MachineKeeper? = nil
    ) {
      self.service = service
      self.monitor = monitor
      self.state = state
      self.clock = clock
      self.run = run
      self.table = table
      self.launchd = launchd
      self.launcher = launcher
      self.isOurs = isOurs
      self.notices = notices
      self.labels = labels
      self.restore = restore
      self.link = link
      self.house = house
      self.near = near
      self.network = network
      self.machine = machine
    }
  }

  /// How long a status may take, and how long a daemon that never answered yet counts as starting.
  static let statusPatience: Double = 5
  static let startPatience: Double = 60

  private struct Greeting {
    let peer: RpcPeer
    let at: Date
    var hasAnswered = false
  }
  private final class Line: Sendable {
    let now = Mutex<Greeting?>(nil)
    let isStopping = Mutex(false)
    /// Also when the mark itself could not be written.
    let stopFailed = Mutex(false)
    /// Tells this daemon what was revoked at the Mac. One at a time, and no look waits for it.
    let telling = Mutex<(peer: RpcPeer, task: Task<Void, Never>)?>(nil)
    var peer: RpcPeer? { now.withLock { $0?.peer } }
  }

  private let parts: Parts
  private let line = Line()
  private let startedAt: Int
  public let supervisor: Supervisor
  public var service: HelperService { parts.service }
  public var monitor: HealthMonitor { parts.monitor }

  public init(_ parts: Parts) {
    self.parts = parts
    startedAt = parts.clock.millis()
    let (line, service, notices, clock) = (line, parts.service, parts.notices, parts.clock)
    let (house, near, network) = (parts.house, parts.near, parts.network)
    let machine = parts.machine
    let (mac, restore) = (service.mac, parts.restore)
    supervisor = Supervisor(
      .init(
        isOurs: parts.isOurs, launcher: parts.launcher,
        serve: { daemon, greeted in
          await house?.serves(daemon.pid)
          await near?.serves(daemon.pid)
          _ = await service.serve(daemon.channel) { peer in
            line.now.withLock { $0 = Greeting(peer: peer, at: clock.now()) }
            machine?.met(peer)
            greeted()
            Self.tell(peer, line, service)
            Task { await network?.greeted() }
          }
          line.now.withLock { $0 = nil }
          // They have nobody to speak to any more, whatever became of the daemon. Neither waits for the other.
          async let nears: Void? = near?.stop()
          await machine?.left()
          await house?.stop()
          _ = await nears
        },
        askToEnd: {
          guard let peer = line.peer else { return }
          let _: Done? = try? await peer.call(.daemonShutdown, Nothing())
        },
        notify: { code, text in _ = await notices.show(title: noticeTitle(code), text: text) },
        isRecorded: { Self.writeDown(parts) }, staysDown: restore.staysDown,
        // The daemon may have ended because its volume went away.
        beforeStart: { mac.closedVolume?.sentence ?? restore.beforeStart() }, run: parts.run,
        table: parts.table, clock: parts.clock))
  }

  /// This process, so that Stop finds it.
  private static func writeDown(_ parts: Parts) -> Bool {
    let pid = getpid()
    guard case .there(let facts) = parts.table.look(pid) else { return false }
    let record = ProcessRecord(
      pid: pid, facts, role: "host", group: false, boot: parts.table.boot())
    return (try? parts.run.add(record)) != nil
  }

  /// Writes itself down for Stop, looks at the Mac once, and starts the daemon unless the owner stopped it.
  public func begin() async {
    // What an earlier run left behind and has ended since.
    for record in parts.run.records().all { parts.run.settle(record, parts.table) }
    _ = Self.writeDown(parts)
    // Before the daemon can ask for a credential, every protection was looked at.
    await parts.monitor.check()
    await parts.link?.look()
    let line = line
    await parts.link?.tells { seen in
      guard let peer = line.peer else {
        throw HelperFailure(.toolFailed, "Xinu Bot is not running")
      }
      return try await peer.call(.daemonLinkSeen, seen)
    }
    let (house, near) = (parts.house, parts.near)
    await parts.network?.leaves {
      await house?.leaves(by: $0)
      await near?.moved()
    }
    await parts.network?.begin { seen in
      guard let peer = line.peer else { return false }
      let done: Done = try await peer.call(.daemonNetworkMoved, seen)
      return done.ok
    }
    await supervisor.start()
  }

  /// The orderly end of the app: the daemon ends first.
  public func end() async {
    await parts.link?.stop()
    await supervisor.stop()
    await parts.machine?.stop()
    parts.run.remove(pid: getpid())
  }

  /// False from the moment a Stop is asked for.
  public var mayStartAnew: Bool { !isStopped && !line.isStopping.withLock { $0 } }

  /// The orderly end of the daemon before the app itself starts anew, as macOS wants after some permissions. What runs
  /// waits in the store. False when a Stop is there or came meanwhile, when the daemon did not end, or while the build of
  /// this app changes: then the app must not end in the way that launchd answers with a start. Its record stays, so that Stop finds the app to the last.
  public func endForNewStart() async -> Bool {
    guard mayStartAnew, await !supervisor.isHeld else { return false }
    // It comes back with the daemon, which says who may call.
    await parts.link?.stop()
    await supervisor.stop()
    guard await machineEnded() else { return false }
    let isOver = await supervisor.condition == .stopped
    let isHeld = await supervisor.isHeld
    return isOver && !isHeld && mayStartAnew
  }

  public var stopMark: StopMark {
    line.stopFailed.withLock { $0 } ? .incomplete : parts.run.mark
  }
  public var isStopped: Bool { stopMark != .none }

  /// The Stop of the menu. The tool learns the records before the daemon is asked to end, and ends what is left, this app
  /// too. Returns only when it could not: then something still runs, or nobody knows.
  public func stopEverything(_ start: @Sendable () throws -> any StopTool) async {
    line.isStopping.withLock { $0 = true }
    defer { line.isStopping.withLock { $0 = false } }
    guard let tool = try? start() else {
      line.stopFailed.withLock { $0 = true }
      try? parts.run.markStopped(.incomplete)
      await parts.link?.stop()
      await supervisor.stop()
      await parts.machine?.stop()
      return
    }
    await tool.noted()
    let ending = Task {
      await parts.link?.stop()
      await supervisor.stop()
      await parts.machine?.stop()
      tool.goOn()
    }
    let isDone = await tool.verdict()
    ending.cancel()
    guard !isDone else { return }
    line.stopFailed.withLock { $0 = true }
    if parts.run.mark == .none { try? parts.run.markStopped(.incomplete) }
  }

  /// After a Stop: with local authentication only, and the daemon comes back paused.
  public func startAgain() async throws -> Bool {
    guard try await service.confirm(.start) else { return false }
    for label in parts.labels where await !parts.launchd.enable(label) {
      throw HelperFailure(.toolFailed, "macOS did not turn the start at login on again")
    }
    try parts.run.clearStopped()
    line.stopFailed.withLock { $0 = false }
    await supervisor.start()
    return true
  }

  func machineEnded() async -> Bool { await parts.machine?.stop() ?? true }

  /// False from the first file of a restore to its last. An older version may not read what is being put in place, and how
  /// a restore goes says nothing about a version (L86).
  public var mayChangeBuild: Bool { !parts.restore.holdsBuild() }

  /// Does this while no daemon runs. `xinu-link` ends after it and comes back with the daemon's list: a restore takes away
  /// the key that it runs with, and a code for a phone must name the new one.
  public func whileStopped(_ work: @Sendable () throws -> Void) async throws -> Bool {
    do {
      guard try await supervisor.whileStopped(work) else { return false }
    } catch {
      await parts.link?.stop()
      throw error
    }
    await parts.link?.stop()
    return true
  }

  /// Why the daemon does not run and will not by itself. Nil while it runs or is about to.
  public func standsStill() async -> String? {
    if isStopped { return "You stopped Xinu Bot. Start it from the menu." }
    return switch await supervisor.condition {
    case .down(let why), .waitsForOwner(let why): why
    case .busy(let what): what.sentence
    case .notOurs: "A part of Xinu Bot does not match its signature, so it was not started."
    case .stopped, .starting, .greeted, .retrying: nil
    }
  }

  /// Cuts this Mac off from every device, and keeps it so until `rejoin` (SEC-129). What runs goes on.
  public func isolate() async throws { try await parts.link?.isolate() }
  public func rejoin() async throws { try await parts.link?.rejoin() }

  /// The owner's choice at this Mac. A relay is tried first, and one that does not lead here changes nothing (rule 17).
  public func connect(by choice: LinkChoice) async throws {
    guard let link = parts.link, let view = link.view else {
      throw HelperFailure(.conflict, "Xinu Bot has not said yet how your devices reach it")
    }
    let kind: LinkRelay.Kind? =
      switch choice {
      case .free: .free
      case .own: .own
      default: nil
      }
    if let kind, await !link.leads(over: kind) {
      let why =
        kind == .free
        ? "iroh's free relay does not answer"
        : view.spent ? "our relay has used its share for this month" : "our relay does not answer"
      throw HelperFailure(.conflict, "\(why). Nothing was changed")
    }
    let params = LinkChooseParams(choice: choice, rev: view.rev)
    let new: LinkView = try await daemon().call(.daemonLinkChoose, params)
    await link.took(new)
  }

  /// The daemon, while it can be asked.
  public func daemon() throws -> any DaemonCalling {
    guard let peer = line.peer else {
      throw HelperFailure(.toolFailed, "Xinu Bot is not running")
    }
    return peer
  }

  /// One question to the daemon that runs now, within a few seconds. An answer of one that ended meanwhile is none.
  private func ask() async -> (condition: HostCondition, status: DaemonStatus?) {
    guard let peer = line.peer else { return (await supervisor.condition, nil) }
    let status: DaemonStatus? = try? await within(seconds: Self.statusPatience, parts.clock) {
      try await peer.call(.daemonStatus, Nothing())
    }
    let condition = await supervisor.condition
    let isSame = line.now.withLock { now in
      guard now?.peer === peer else { return false }
      if status != nil { now?.hasAnswered = true }
      return true
    }
    // It ended while it was asked, so what it was before that says nothing.
    guard isSame else { return (await supervisor.condition, nil) }
    guard let status else { return (condition, nil) }
    service.noteEpoch(status.epoch)
    // Apart: the state is judged from an answer that was just given, not from one before a slow delivery.
    Self.tell(peer, line, service)
    return (condition, status)
  }

  private func state(_ condition: HostCondition, _ status: DaemonStatus?) -> HostState {
    if line.isStopping.withLock({ $0 }) { return .stopping }
    switch stopMark {
    case .incomplete: return .stopIncomplete
    case .stopped: return .stopped
    case .none: break
    }
    switch condition {
    case .stopped: return .stopped
    case .starting: return .starting
    case .retrying: return .retrying
    case .busy(let why): return .busy(why)
    case .down(let why): return .down(why)
    case .waitsForOwner(let why): return .waitsForOwner(why)
    case .notOurs: return .notOurs
    case .greeted:
      if let status, status.serving { return .serving }
      if parts.restore.isUnderWay() { return .restoring }
      if status != nil { return .starting }
      let isNew = line.now.withLock { now in
        guard let now else { return true }
        return !now.hasAnswered
          && parts.clock.now().timeIntervalSince(now.at) < Self.startPatience
      }
      return isNew ? .starting : .silent
    }
  }

  public func look() async -> HostView {
    let (condition, status) = await ask()
    let state = state(condition, status)
    var inputs = monitor.inputs()
    inputs.daemonEpoch = status?.epoch
    inputs.reported = status?.components ?? []
    inputs.daemon =
      switch state {
      case .stopping: .stopping
      case .stopped: .stopped
      case .stopIncomplete: .stopIncomplete
      case .starting: .starting
      case .restoring: .restoring
      case .serving: .running
      case .silent: .silent
      case .retrying: .retrying
      case .busy(let what): .down(what.sentence)
      case .down(let why): .down(why)
      case .waitsForOwner(let why): .restoreWaits(why)
      case .notOurs: .down("Xinu Bot was not started.")
      }
    inputs.signatureFault = state == .notOurs
    inputs.link = parts.link?.health
    inputs.relays = parts.link?.view
    return HostView(
      state: state, status: status,
      hasAnswered: line.now.withLock { $0?.hasAnswered == true }, inputs: inputs,
      pendingRevocations: service.enrolment.pendingRevocations)
  }

  /// On the computer of another person: what its operator sees of this installation (R-247), and the daemon's word that
  /// the level or the operator's acts are others now. What does not work is tried again at the next look.
  public func followHost(_ state: HostState) async {
    let (installation, now) = (service.installation, parts.clock.millis())
    guard installation.isHosted else { return }
    if let own = try? service.secrets.identity().publicKey.x963Representation {
      try? installation.write(
        .init(
          state: state.forOperator, version: service.appVersion,
          daemonKeyHash: daemonKeyHash(of: base64url(own)),
          linkId: (try? parts.link?.place())?.id, startedAt: startedAt,
          agreed: parts.state.now.agreed), at: now)
    }
    guard installation.hasNews(now), let peer = line.peer,
      let done: Done = try? await peer.call(.daemonInstallationChanged, Nothing()), done.ok
    else { return }
    installation.wasTold(now)
  }

  /// Says "paused" only on the daemon's word. `expectedBackAt` is of a pause before a planned stop: when the Mac is
  /// expected back.
  public func pause(expectedBackAt: Date? = nil) async -> PauseAnswer {
    guard let daemon = try? daemon() else { return .noAnswer }
    let params = PauseParams(expectedBackAt: expectedBackAt?.millis)
    do {
      let done: Done = try await within(seconds: Self.pausePatience, parts.clock) {
        try await daemon.call(.daemonPause, params)
      }
      return done.ok ? .paused : .refused("Xinu Bot did not pause.")
    } catch let failure as HelperFailure where ![.timeout, .outcomeUnknown].contains(failure.code) {
      return .refused(failure.message)
    } catch {
      return .noAnswer
    }
  }

  public func resume() async throws -> Bool {
    let daemon = try daemon()
    guard try await service.confirm(.resume) else { return false }
    // What the owner has read here after a restore. The daemon may have been away then, and refuses until it knows.
    if let epoch = service.acceptedRestore {
      let _: Done? = try? await daemon.call(.daemonRestoreSeen, RestoreSeenParams(epoch: epoch))
    }
    do {
      let done: Done = try await daemon.call(.daemonResume, Nothing())
      return done.ok
    } catch let failure as HelperFailure where failure.code == .outcomeUnknown {
      // Before the owner tries again, how it is now.
      guard let status = await ask().status else { throw failure }
      if !status.paused { return true }
      throw HelperFailure(.outcomeUnknown, "Xinu Bot did not answer and is still paused")
    }
  }

  /// Here at once. The daemon is told now, and again at each look and each start until it has said that it knows.
  public func revoke(_ deviceId: String) async throws {
    try service.enrolment.deviceRevoked(deviceId, keyIds: [], isPending: true)
    if let peer = line.peer { await Self.tell(peer, line, service)?.value }
  }

  /// Tells the daemon what was revoked at the Mac, each once. What it does not take is told again at the next look.
  @discardableResult
  private static func tell(
    _ peer: RpcPeer, _ line: Line, _ service: HelperService
  ) -> Task<Void, Never>? {
    line.telling.withLock { now in
      if let now, now.peer === peer { return now.task }
      guard !service.enrolment.pendingRevocations.isEmpty else { return nil }
      let task = Task {
        var told: Set<String> = []
        while let id = next(told, peer, line, service) {
          told.insert(id)
          await deliver(id, service, peer)
        }
      }
      now = (peer, task)
      return task
    }
  }

  /// One that was revoked meanwhile is taken along, up to the moment this says that there is no more.
  private static func next(
    _ told: Set<String>, _ peer: RpcPeer, _ line: Line, _ service: HelperService
  ) -> String? {
    line.telling.withLock { now in
      let id = service.enrolment.pendingRevocations.subtracting(told).min()
      if id == nil, now?.peer === peer { now = nil }
      return id
    }
  }

  /// Saying it twice changes nothing.
  private static func deliver(
    _ id: String, _ service: HelperService, _ daemon: any DaemonCalling
  ) async {
    do {
      let done: Done = try await daemon.call(.daemonDeviceRevoke, DeviceParams(deviceId: id))
      guard done.ok else { return }
    } catch let failure as HelperFailure where failure.code == .notFound {
      // It has no such device, so there is nothing left to revoke.
    } catch {
      return
    }
    try? service.enrolment.revocationArrived(id)
  }

  /// What the owner has to end when this Mac is lost, by name and in this order.
  public func losses() async throws -> [LossItem] {
    let list: LossList = try await daemon().call(.daemonLossList, Nothing())
    return list.items
  }

  public func devices() async -> HostDevices {
    let enrolment = service.enrolment
    let list: DevicesAnswer? = try? await daemon().call(.daemonDeviceList, Nothing())
    // What was revoked here is no paired device, whatever the daemon says.
    let paired = list?.devices.filter { $0.state != .revoked && !enrolment.isRevoked($0.id) }
    let pending = enrolment.pendingRevocations.sorted()
    return HostDevices(
      paired: paired?.map {
        .init(
          id: $0.id, name: shownName($0.name), canApprove: $0.canApprove,
          opensVault: $0.opensVault == true)
      },
      pending: pending.map {
        .init(id: $0, name: shownName(enrolment.name(of: $0)), canApprove: false)
      })
  }
}

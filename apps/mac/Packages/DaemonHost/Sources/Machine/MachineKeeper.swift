import Darwin
import Foundation
import HelperCore
import LinkCore
import MacCore
import Synchronization
import XinuProtocol

/// Starts, records and ends `xinu-vm`, the program that runs the bot's Mac (L60, rules 1, 9, 11 and 12). It is the namespace
/// `vm`. When and whether the guest runs is the daemon's to say; here it is only seen to that nothing of it outlives its
/// time: not without a record, not without a daemon, and not after a Stop.
public actor MachineKeeper: NamespaceHandling {
  /// What a guest may take to shut down, and `xinu-vm` around it. Then it is ended by force.
  static let shutdown: Double = 75
  /// So long the end of Xinu Host waits for it. After that `xinu-vm` goes on alone, and its record says that it is there.
  static let patience: Double = 15
  /// How often the process of the system is looked for that the guest runs in.
  static let softenings = 60
  static let softenEvery: Double = 1

  public struct Parts: Sendable {
    /// The program in the app.
    var program: String
    var data: URL
    /// Checked before each start.
    var isOurs: @Sendable () -> Bool
    var run: RunFolder
    var table: any ProcessTable
    var clock: any HostClock
    var place: @Sendable () -> MachinePlace
    var soften: @Sendable (_ disk: URL, _ own: Int32) -> Bool = Softening.soften
    /// The disk with the guest's helper, in the folder of the guests. Nil: it could not be made.
    var kit: @Sendable (_ vm: URL) async -> URL?
    /// Keeps the password of the guest's account, or takes it away.
    var keepLogin: @Sendable (_ space: String, _ password: String?) throws -> Void
    /// Another launcher, in tests only.
    var launcher: (@Sendable (MachineSandbox) -> any DaemonLaunching)?

    public init(
      program: String, data: URL, isOurs: @escaping @Sendable () -> Bool, run: RunFolder,
      table: any ProcessTable, clock: any HostClock,
      kit: @escaping @Sendable (_ vm: URL) async -> URL?,
      keepLogin: @escaping @Sendable (_ space: String, _ password: String?) throws -> Void
    ) {
      self.program = program
      self.data = data
      self.isOurs = isOurs
      self.run = run
      self.table = table
      self.clock = clock
      self.kit = kit
      self.keepLogin = keepLogin
      place = { DataRoot.machines(of: data) }
    }

    /// The door of the daemon's proxy. Only a guest's program is let through it.
    var way: String { Disk.path(run.folder.appending(path: "web.sock")) }
  }

  struct Run {
    let attempt: Int
    let process: any RunningDaemon
    var stage = VmStatus.Stage.started
    var isResting = false
    var inside: VmInside?
    /// It said itself that it failed.
    var hasFailed = false
    /// It said that the guest is off, or was told to end it.
    var mayEnd = false
    /// How long it has to end once its channel is closed.
    var patience = LinkKeeper.orderly
    var limit: Task<Void, Never>?
    /// Of one that is made, how far it is, and how it came out.
    var making: MakingView?
    var made: MakingEnd?
  }

  let parts: Parts
  /// A daemon speaks with us. What an earlier one asked for and is only read now starts nothing.
  let hasDaemon = Mutex(false)
  var run: Run?
  /// How the last making came out.
  var lastMade: MakingEnd?
  /// The folder of the guest is being changed, so nothing starts on it.
  var isChanging = false
  /// What Apple offers, and when it said so.
  var image: (os: String, at: Date)?
  private var last: (attempt: Int, hasFailed: Bool)?
  var following: Task<Void, Never>?
  /// What its last configuration would have shared. It is not started again as long as that is so.
  private var shares: [VmHost.Shares] = []
  /// Those who wait for its next word, or its end.
  private var waiting: [Once<Bool>] = []

  public init(_ parts: Parts) { self.parts = parts }

  private func launcher(in box: MachineSandbox) -> any DaemonLaunching {
    if let launcher = parts.launcher { return launcher(box) }
    let (program, data) = (parts.program, parts.data)
    return Launcher(
      plan: { _ in box.plan(program: program, data: data) },
      // It writes nothing by itself. What the framework says may name a file of the owner.
      log: { _ in })
  }

  public func handle(_ method: HelperMethod, _ params: JSONValue) async throws -> JSONValue {
    switch method {
    case .vmPrecheck: return try jsonValue(facts())
    case .vmStatus: return try jsonValue(status)
    case .vmStart:
      let p = try fromJSON(VmStartParams.self, params)
      // Made anew only after an update. Without it the guest goes on with the helper that it has.
      var kit: URL?
      if let guest = parts.place().guest {
        kit = await parts.kit(guest.files.root.deletingLastPathComponent())
      }
      try start(p, kit)
    case .vmStop:
      let p = try fromJSON(VmStopParams.self, params)
      stop(p.attempt, byForce: p.force)
    case .vmPause: await pause(try fromJSON(VmAttempt.self, params).attempt)
    case .vmRest:
      let attempt = try fromJSON(VmAttempt.self, params).attempt
      try await order(.rest(attempt: attempt), attempt, isResting: true)
    case .vmWake:
      let p = try fromJSON(VmWakeParams.self, params)
      try await order(
        .wake(attempt: p.attempt, proxy: p.proxy.map { ProxyCredential($0) }), p.attempt,
        isResting: false)
    default: throw HelperFailure(.unsupported, "\(method.rawValue) is not in this build")
    }
    return .object(["ok": .bool(true)])
  }

  /// A daemon speaks with us from now on.
  public nonisolated func met() { hasDaemon.withLock { $0 = true } }

  /// Its channel has ended. The guest is shut down in order, and nobody waits for it here.
  public nonisolated func left() async {
    hasDaemon.withLock { $0 = false }
    await letGo()
  }

  /// Before Xinu Host ends.
  public func stop() async {
    await left()
    _ = await following?.isOver(within: Self.patience, parts.clock)
  }

  /// `xinu-vm` shuts its guest down by itself once nobody speaks with it.
  private func letGo() {
    guard let run else { return }
    self.run?.mayEnd = true
    self.run?.patience = Self.shutdown
    run.limit?.cancel()
    run.process.channel.close(.exit)
  }

  // MARK: What the daemon asks for

  private func start(_ p: VmStartParams, _ kit: URL?) throws {
    if let run {
      // The answer was lost, and it asks again.
      if run.attempt == p.attempt { return }
      throw HelperFailure(.conflict, "this Mac runs already")
    }
    // The same, and it has ended since. How it ended is in the status.
    if p.attempt == last?.attempt { return }
    let place = try placeForStart()
    guard let guest = place.guest else { throw HelperFailure(.notFound, "there is no Mac here") }
    guard guest.space == p.space else {
      throw HelperFailure(.policyBlocked, "this Mac was made for another space")
    }
    let (process, record) = try launch(
      as: "machine",
      in: MachineSandbox(
        work: .run(way: parts.way), folder: Disk.path(guest.files.root), kit: kit.map(Disk.path)))
    run = Run(attempt: p.attempt, process: process)
    send(
      .start(
        attempt: p.attempt, folder: Disk.path(guest.files.root),
        size: GuestSize(memoryMb: UInt64(max(p.size.memoryMb, 0)), cpus: p.size.cpus),
        way: parts.way, proxy: ProxyCredential(p.proxy), kit: kit.map(Disk.path)))
    let disk = guest.files.live.appending(path: GuestFolder.disk)
    following = Task {
      let softening = Task { await self.soften(disk, process) }
      await self.follow(process, record)
      softening.cancel()
    }
  }

  func stop(_ attempt: Int, byForce: Bool) {
    guard let run, run.attempt == attempt else { return }
    self.run?.mayEnd = true
    if byForce { return run.process.signal(SIGKILL) }
    send(.stop(attempt: attempt))
    endLater()
  }

  /// It answers once the guest stands still, or is gone.
  private func pause(_ attempt: Int) async {
    guard run?.attempt == attempt else { return }
    run?.mayEnd = true
    send(.pause(attempt: attempt))
    endLater()
    await waits(attempt, until: true)
  }

  private func order(_ order: Order, _ attempt: Int, isResting: Bool) async throws {
    guard let run, run.attempt == attempt, !run.mayEnd else {
      throw HelperFailure(.notFound, "this Mac does not run")
    }
    send(order)
    await waits(attempt, until: isResting)
    guard self.run?.attempt == attempt else {
      throw HelperFailure(.toolFailed, "this Mac has ended")
    }
  }

  // MARK: The program that runs

  /// Nothing runs on the folder of the guest, and something may.
  func placeForStart() throws -> MachinePlace {
    guard hasDaemon.withLock({ $0 }), !parts.run.isStopped else {
      throw HelperFailure(.conflict, "Xinu Bot is ending")
    }
    return try placeForChange()
  }
  func placeForChange() throws -> MachinePlace {
    guard run == nil, !isChanging, !isLeftRunning else {
      throw HelperFailure(.conflict, "this Mac is still shutting down")
    }
    let place = parts.place()
    guard place.disk != nil else {
      throw HelperFailure(.unsupported, "the volume of this Mac is not open")
    }
    return place
  }

  /// `xinu-vm`, written down before it gets its first order.
  func launch(as role: String, in box: MachineSandbox) throws -> (
    process: any RunningDaemon, record: ProcessRecord
  ) {
    guard parts.isOurs() else {
      throw HelperFailure(.toolFailed, "a part of Xinu Bot does not match its signature")
    }
    guard let process = try? launcher(in: box).launch() else {
      throw HelperFailure(.toolFailed, "its program did not start")
    }
    // Without its record Stop would not find it, so it gets no order and no guest.
    guard let record = record(process, role) else {
      process.signal(SIGKILL)
      throw HelperFailure(.toolFailed, "its program could not be written down")
    }
    return (process, record)
  }

  private func record(_ process: any RunningDaemon, _ role: String) -> ProcessRecord? {
    guard case .there(let facts) = parts.table.look(process.pid) else { return nil }
    let new = ProcessRecord(
      pid: process.pid, facts, role: role, group: true, boot: parts.table.boot())
    return (try? parts.run.add(new)) == nil ? nil : new
  }

  /// One of an earlier Xinu Host may still shut its guest down. Two on one disk would destroy it.
  var isLeftRunning: Bool {
    let records = parts.run.records().all.filter {
      $0.role == "machine" && $0.pid != run?.process.pid
    }
    for record in records { parts.run.settle(record, parts.table) }
    return records.contains { parts.table.remains(of: $0).state != .gone }
  }

  func follow(_ process: any RunningDaemon, _ record: ProcessRecord) async {
    for await line in process.channel.lines {
      // A line that is no report says nothing.
      if let report = try? JSONDecoder().decode(Report.self, from: line) { take(report) }
    }
    await process.end(within: run?.patience ?? LinkKeeper.orderly, parts.clock)
    if let run {
      run.limit?.cancel()
      last = (run.attempt, run.hasFailed || !run.mayEnd)
      if run.making != nil { lastMade = run.made }
    }
    run = nil
    parts.run.settle(record, parts.table)
    tellWaiting()
  }

  private func take(_ report: Report) {
    guard let attempt = run?.attempt else { return }
    if run?.making != nil { return takeMaking(report, attempt) }
    switch report {
    case .refused(attempt, let shares, _):
      self.shares = shares.map { VmHost.Shares(rawValue: $0.rawValue) }
    case .stage(attempt, let stage, _, _, let isResting, let inside):
      switch stage {
      case .failed: run?.hasFailed = true
      case .off: run?.mayEnd = true
      default:
        run?.stage = VmStatus.Stage(rawValue: stage.rawValue)
        run?.isResting = isResting
        run?.inside = inside.map { VmInside($0) }
      }
    default: return
    }
    tellWaiting()
  }

  /// Until it stands still, or does not any more, or has ended.
  private func waits(_ attempt: Int, until isResting: Bool) async {
    while let run, run.attempt == attempt, run.isResting != isResting {
      let next = Once<Bool>()
      waiting.append(next)
      guard await next.wait() != nil else { return }
    }
  }
  func tellWaiting() {
    for one in waiting { one.set(true) }
    waiting = []
  }

  /// A guest that does not end in time is ended by force.
  private func endLater() {
    guard let run, run.limit == nil else { return }
    self.run?.limit = Task { [clock = parts.clock, process = run.process] in
      guard (try? await clock.sleep(seconds: Self.shutdown)) != nil else { return }
      process.signal(SIGKILL)
    }
  }

  func soften(_ disk: URL, _ process: any RunningDaemon) async {
    for _ in 0..<Self.softenings {
      if parts.soften(disk, process.pid) { return }
      guard (try? await parts.clock.sleep(seconds: Self.softenEvery)) != nil else { return }
    }
  }

  /// What an order holds is written down nowhere: it may be the credential of the way out.
  func send(_ order: Order) {
    guard let line = try? JSONEncoder().encode(order) else { return }
    run?.process.channel.send(line)
  }

  // MARK: What is known here

  private var status: VmStatus {
    let free = parts.place().disk.flatMap(Disk.free)
    guard let run else {
      return VmStatus(
        attempt: last?.attempt, stage: last?.hasFailed == true ? .failed : .off, volumeFree: free)
    }
    // Its place and its memory are free only once the process has ended, so until then it is not off.
    return VmStatus(
      attempt: run.attempt, stage: run.stage, volumeFree: free, resting: run.isResting,
      inside: run.inside)
  }

  private func facts() throws -> VmHost {
    let place = parts.place()
    var volume: VmVolume?
    if place.kind == .open, let disk = place.disk {
      guard let used = Disk.used(at: disk), let free = Disk.free(at: disk) else {
        throw HelperFailure(.toolFailed, "the volume of this Mac does not say how full it is")
      }
      volume = VmVolume(used: used, free: free)
    }
    guard let startFree = Disk.free(at: Disk.start) else {
      throw HelperFailure(.toolFailed, "the start disk does not say how full it is")
    }
    let (guest, info) = (place.guest, ProcessInfo.processInfo)
    let os = info.operatingSystemVersion
    let image = image.flatMap { isFresh($0.at) ? $0.os : nil }
    return VmHost(
      // Nothing sets Xinu Bot up for another person than the owner of the Mac yet.
      role: .operator, guestSpace: guest?.space,
      attempt: run?.attempt ?? (isLeftRunning ? 0 : nil),
      memoryMb: Int(info.physicalMemory / (1024 * 1024)), place: place.kind,
      startDiskFree: startFree, volume: volume, liveHeld: guest?.files.held ?? 0,
      copies: (guest?.files.kept ?? []).map { VmHost.Copies(rawValue: $0.rawValue) },
      hostOs: "\(os.majorVersion).\(os.minorVersion).\(os.patchVersion)", imageOs: image,
      guestOs: guest?.files.os,
      shares: shares)
  }
}

extension ProxyCredential {
  fileprivate init(_ given: VmProxy) {
    self.init(username: given.username, password: given.password)
  }
}

extension VmInside {
  fileprivate init(_ word: Inside) {
    self.init(
      level: Level(rawValue: word.level.rawValue), swapBytes: word.swap,
      diskFreeBytes: word.diskFree)
  }
}

import Darwin
import Foundation
import HelperCore
import Installations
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
  /// So many looks, a second each, has the process of the system to end after `xinu-vm`. Then it is ended by force.
  static let machineLooks = 5
  /// More than this no daemon of ours asks for (L60, rule 5).
  static let largest = GuestSize(memoryMb: 8192, cpus: 4)

  public struct Parts: Sendable {
    /// The program in the app.
    var program: String
    var data: URL
    /// Checked before each start.
    var isOurs: @Sendable () -> Bool
    var run: RunFolder
    var table: any ProcessTable
    var clock: any HostClock
    var hostOS = ProcessInfo.processInfo.operatingSystemVersion
    var place: @Sendable () -> MachinePlace
    var soften: @Sendable (_ disk: URL, _ own: Int32) -> Bool = GuestProcess.soften
    /// The processes of the system in which a guest runs on this disk.
    var machines: @Sendable (_ disk: URL) -> [Int32] = GuestProcess.machines
    /// The disk with the guest's helper, in the folder of the guests. Nil: it could not be made.
    var kit: @Sendable (_ vm: URL) async -> URL?
    /// Keeps the password of the guest's account, or takes it away.
    var keepLogin: @Sendable (_ space: String, _ password: String?) throws -> Void
    /// What the host says of others at work here. Nil: there is nobody else (R-246).
    var host: @Sendable () -> HostNotice?
    /// Gets why a guest failed, and nothing else that `xinu-vm` writes.
    var log: @Sendable (Data) -> Void
    /// Another launcher, in tests only.
    var launcher: (@Sendable (MachineSandbox) -> any DaemonLaunching)?

    public init(
      program: String, data: URL, isOurs: @escaping @Sendable () -> Bool, run: RunFolder,
      table: any ProcessTable, clock: any HostClock,
      kit: @escaping @Sendable (_ vm: URL) async -> URL?,
      keepLogin: @escaping @Sendable (_ space: String, _ password: String?) throws -> Void,
      host: @escaping @Sendable () -> HostNotice? = { nil },
      log: @escaping @Sendable (Data) -> Void
    ) {
      self.program = program
      self.data = data
      self.isOurs = isOurs
      self.run = run
      self.table = table
      self.clock = clock
      self.kit = kit
      self.keepLogin = keepLogin
      self.host = host
      self.log = log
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
    var files: GuestFolder?
    var size: GuestSize?
    var observed: String?
    var issued = 0
    var completed = 0
    var inside: VmInside?
    /// It said itself that it failed.
    var hasFailed = false
    /// It said that the guest is off, or was told to end it.
    var mayEnd = false
    /// Nothing of it is waited for any more.
    var isForced = false
    /// How long it has to end once its channel is closed.
    var patience = LinkKeeper.orderly
    var limit: Task<Void, Never>?
    /// So many seconds it goes on without a daemon, for the work in it (L60c).
    var aloneFor = 0
    /// Of one that is made, how far it is, and how it came out.
    var making: MakingView?
    var made: MakingEnd?
  }

  /// It was asked for, and its program has not started: the disk with its helper comes first, and others are heard meanwhile.
  struct Asked: Equatable {
    let attempt: Int
    let isMaking: Bool
    let daemon: Int
  }

  let parts: Parts
  private let daemons = Mutex<Daemons>(Daemons())
  private struct Daemons {
    var count = 0
    var isThere = false
    /// Takes the pictures of the guest's screen.
    var line: (any DaemonCalling)?
  }
  var run: Run?
  var asked: Asked?
  /// How the last making came out.
  var lastMade: MakingEnd?
  /// The folder of the guest is being changed, so nothing starts on it.
  var isChanging = false
  /// What Apple offers, and when it said so.
  var image: (os: String, at: Date)?
  /// The one that ran last, or was stopped before it began.
  var last: (attempt: Int, hasFailed: Bool)?
  /// Where the leftovers of an earlier making have been looked for.
  var cleared: URL?
  var warning: String?
  var cleanupPending = false
  var imageBusy = false
  var imageRetry: Date?
  var retryDelay: Double = 30
  var following: Task<Void, Never>?
  /// What its last configuration would have shared. It is not started again as long as that is so.
  private var shares: [VmHost.Shares] = []
  /// Those who wait for its next word, or its end.
  private var waiting: [Once<Bool>] = []
  /// What the view and the one folder have asked `xinu-vm`, by its number.
  /// `looks`: the captures that the daemon has asked for, and of which of them a picture is with it now.
  var desk = (last: 0, asked: [Int: Once<DeskAnswer>](), looks: [Int: Bool]())
  var pendingTransitions: Int { waiting.count }

  public init(_ parts: Parts) { self.parts = parts }

  /// For one start: each program has its own measure of what it may write.
  func launcher(in box: MachineSandbox) -> any DaemonLaunching {
    if let launcher = parts.launcher { return launcher(box) }
    let (program, data) = (parts.program, parts.data)
    let log = MachineLog(parts.log)
    return Launcher(
      plan: { _ in box.plan(program: program, data: data) }, log: { log.take($0) })
  }

  public func handle(_ method: HelperMethod, _ params: JSONValue) async throws -> JSONValue {
    switch method {
    case .vmPrecheck:
      await clearLeftovers()
      return try jsonValue(facts())
    case .vmStatus: return try jsonValue(status)
    case .vmStart:
      try await start(try fromJSON(VmStartParams.self, params))
    case .vmStop:
      let p = try fromJSON(VmStopParams.self, params)
      stop(p.attempt, byForce: p.force)
    case .vmPause: try await pause(try fromJSON(VmAttempt.self, params).attempt)
    case .vmRest:
      let attempt = try fromJSON(VmAttempt.self, params).attempt
      try await order(.rest(attempt: attempt), attempt)
    case .vmWake:
      let p = try fromJSON(VmWakeParams.self, params)
      try await order(
        .wake(attempt: p.attempt, proxy: p.proxy.map { ProxyCredential($0) }), p.attempt)
    default: return try await atDesk(method, params)
    }
    return .object(["ok": .bool(true)])
  }

  /// Which daemon speaks with us. Nil: none. What an earlier one asked for starts nothing any more.
  public nonisolated var daemon: Int? { daemons.withLock { $0.isThere ? $0.count : nil } }

  /// The daemon that takes the pictures. Nil: none.
  nonisolated var line: (any DaemonCalling)? { daemons.withLock { $0.line } }

  /// A daemon speaks with us from now on.
  public nonisolated func met(_ line: (any DaemonCalling)? = nil) {
    daemons.withLock { $0 = Daemons(count: $0.count + 1, isThere: true, line: line) }
  }

  /// Its channel has ended. The guest is shut down in order, and nobody waits for it here.
  public nonisolated func left() async {
    let count = daemons.withLock { all in
      (all.isThere, all.line) = (false, nil)
      return all.count
    }
    await goesOnAlone(since: count)
  }

  /// With work in it that goes on, the guest waits for the next daemon for a while.
  private func goesOnAlone(since count: Int) {
    guard let run, !run.mayEnd, run.making == nil, run.aloneFor > 0 else { return letGo() }
    let (attempt, seconds) = (run.attempt, Double(run.aloneFor))
    asked = nil
    // Nobody is there who takes them.
    desk.looks = [:]
    Task { [clock = parts.clock] in
      guard (try? await clock.sleep(seconds: seconds)) != nil else { return }
      // The next one says itself what becomes of it, and this one may have come and gone again.
      guard self.run?.attempt == attempt, daemons.withLock({ !$0.isThere && $0.count == count })
      else { return }
      letGo()
    }
  }

  /// Before Xinu Host ends.
  @discardableResult public func stop() async -> Bool {
    daemons.withLock { ($0.isThere, $0.line) = (false, nil) }
    // Without Xinu Host nobody would end it after its time.
    letGo()
    if let following, !(await following.isOver(within: Self.patience, parts.clock)) { return false }
    return run == nil && parts.run.records().isWhole && !isAnyLeft()
  }

  /// `xinu-vm` shuts its guest down by itself once nobody speaks with it.
  private func letGo() {
    asked = nil
    guard let run else { return }
    self.run?.mayEnd = true
    self.run?.patience = Self.shutdown
    run.limit?.cancel()
    run.process.channel.close(.exit)
  }

  // MARK: What the daemon asks for

  private func start(_ p: VmStartParams) async throws {
    if let run {
      // The answer was lost, and it asks again.
      if run.attempt == p.attempt { return }
      throw HelperFailure(.conflict, "this Mac runs already")
    }
    // The same, and it is about to start, has ended since or was stopped before it began. How that was is in the status.
    if p.attempt == asked?.attempt || p.attempt == last?.attempt { return }
    let size = try Self.size(p.size.memoryMb, p.size.cpus)
    let first = try Self.guest(of: p.space, in: placeForStart())
    let ask = Asked(attempt: p.attempt, isMaking: false, daemon: daemon ?? 0)
    asked = ask
    defer { if asked == ask { asked = nil } }
    // Made anew only after an update. Without it the guest goes on with the helper that it has.
    let kit = await parts.kit(first.files.root.deletingLastPathComponent())
    // Meanwhile a Stop, a Pause or the end of the daemon may have come.
    let guest = try Self.guest(of: p.space, in: placeForStart(of: ask))
    guard let os = guest.files.runningOS, guest.files.mayRun(os, on: parts.hostOS) else {
      throw HelperFailure(.unsupported, Self.tooNew)
    }
    if p.copyFirst == true { try copy(guest.files) }
    let (process, record) = try launch(
      as: .machine,
      in: MachineSandbox(
        // What it can go back to is out of its reach.
        work: .run(way: parts.way), folder: Disk.path(guest.files.live), kit: kit.map(Disk.path)))
    asked = nil
    warning = nil
    run = Run(attempt: p.attempt, process: process, files: guest.files, size: size)
    send(
      .start(
        attempt: p.attempt, folder: Disk.path(guest.files.root),
        size: size, way: parts.way, proxy: ProxyCredential(p.proxy), kit: kit.map(Disk.path)))
    let disk = guest.files.live.appending(path: GuestFolder.disk)
    following = Task {
      let softening = Task { await self.soften(disk, process) }
      await self.follow(process, record, on: [disk])
      softening.cancel()
    }
  }

  /// Code of strangers comes next. It was shut down in order, or it would not be at rest here, and the copy shares its blocks
  /// with the disk. Without one nothing starts (L60, rule 52).
  private func copy(_ files: GuestFolder) throws {
    do { try files.take(.beforeRun) } catch {
      throw HelperFailure(.toolFailed, "a copy of this Mac to go back to could not be made")
    }
  }

  /// Its macOS updated itself. Apple's framework answers for an image and for a kind of Mac, and not for that.
  private static let tooNew =
    "the macOS in the guest is newer than this Mac’s and than the one it was made with, and nobody can say whether it runs here. Update this Mac or use Set Back"

  private static func guest(of space: String, in place: MachinePlace) throws -> MachinePlace.Guest {
    guard let guest = place.guest else { throw HelperFailure(.notFound, "there is no Mac here") }
    guard guest.space == space else {
      throw HelperFailure(.policyBlocked, "this Mac was made for another space")
    }
    guard guest.files.isMade else {
      throw HelperFailure(.toolFailed, "this Mac is damaged. Use Set Back or Delete")
    }
    return guest
  }

  static func size(_ memoryMb: Int, _ cpus: Int) throws -> GuestSize {
    guard (1...Int(largest.memoryMb)).contains(memoryMb), (1...largest.cpus).contains(cpus) else {
      throw HelperFailure(.invalidArgument, "no Mac has this size")
    }
    return GuestSize(memoryMb: UInt64(memoryMb), cpus: cpus)
  }

  func stop(_ attempt: Int, byForce: Bool) {
    guard let run else { return neverStarts(attempt) }
    guard run.attempt == attempt else { return }
    self.run?.mayEnd = true
    if byForce {
      self.run?.isForced = true
      return run.process.signal(SIGKILL)
    }
    send(.stop(attempt: attempt))
    endLater()
  }

  /// Its program has not started, and does not any more. From now on the status answers for it: whoever waits for its end
  /// would wait for ever while it speaks of the one before.
  public func releaseUnused(_ kept: KeptPlace) {
    guard daemon == kept.daemon, run == nil, asked == nil, last?.attempt != kept.attempt else {
      return
    }
    neverStarts(kept.attempt)
  }

  private func neverStarts(_ attempt: Int) {
    if asked?.attempt == attempt { asked = nil }
    if last?.attempt != attempt { last = (attempt, false) }
  }

  /// It answers once the guest stands still, or is gone.
  private func pause(_ attempt: Int) async throws {
    guard let run else { return neverStarts(attempt) }
    guard run.attempt == attempt else { return }
    self.run?.mayEnd = true
    let number = run.issued + 1
    self.run?.issued = number
    send(.pause(attempt: attempt))
    endLater()
    await waits(attempt, through: number)
    try Task.checkCancellation()
  }

  private func order(_ order: Order, _ attempt: Int) async throws {
    guard let run, run.attempt == attempt, !run.mayEnd else {
      throw HelperFailure(.notFound, "this Mac does not run")
    }
    let number = run.issued + 1
    self.run?.issued = number
    send(order)
    await waits(attempt, through: number)
    guard let current = self.run, current.attempt == attempt, current.completed >= number,
      !current.mayEnd
    else {
      throw HelperFailure(.toolFailed, "this Mac has ended")
    }
  }

  // MARK: The program that runs

  /// Nothing runs on the folder of the guest, and something may. `ask`: the one that looks once more right before it starts.
  func placeForStart(of ask: Asked? = nil) throws -> MachinePlace {
    guard let daemon, ask == nil || ask?.daemon == daemon, !parts.run.isStopped else {
      throw HelperFailure(.conflict, "Xinu Bot is ending")
    }
    guard ask == nil || asked == ask else {
      throw HelperFailure(.conflict, "it was stopped before it began")
    }
    return try placeForChange(of: ask)
  }
  func placeForChange(of ask: Asked? = nil) throws -> MachinePlace {
    guard run == nil, asked == ask, !isChanging, !isAnyLeft() else {
      throw HelperFailure(.conflict, "this Mac is starting or still shutting down")
    }
    let place = parts.place()
    guard place.disk != nil else {
      throw HelperFailure(.unsupported, "the volume of this Mac is not open")
    }
    return place
  }

  /// `xinu-vm`, written down before it gets its first order.
  func launch(as child: HostChild, in box: MachineSandbox) throws -> (
    process: any RunningDaemon, record: ProcessRecord
  ) {
    guard parts.isOurs() else {
      throw HelperFailure(.toolFailed, "a part of Xinu Bot does not match its signature")
    }
    guard let process = try? launcher(in: box).launch() else {
      throw HelperFailure(.toolFailed, "its program did not start")
    }
    // Without its record Stop would not find it, so it gets no order and no guest.
    guard let record = try? parts.run.add(child, process, parts.table) else {
      process.signal(SIGKILL)
      throw HelperFailure(.toolFailed, "its program could not be written down")
    }
    // A Stop that began meanwhile may have read the records before this one stood there.
    guard !parts.run.isStopped else {
      process.signal(SIGKILL)
      throw HelperFailure(.conflict, "Xinu Bot is ending")
    }
    return (process, record)
  }

  private var reaping: [Int32: ProcessRecord] = [:]

  private func reapLater(_ record: ProcessRecord) {
    guard reaping[record.pid] != record else { return }
    reaping[record.pid] = record
    Task { [parts] in
      guard (try? await parts.clock.sleep(seconds: Self.shutdown)) != nil,
        reaping[record.pid] == record, run?.process.pid != record.pid,
        parts.run.records().all.contains(record)
      else { return }
      reaping[record.pid] = nil
      for pid in parts.table.remains(of: record).ours { parts.table.signal(pid, SIGKILL) }
      parts.run.settle(record, parts.table)
    }
  }

  /// One of an earlier Xinu Host may still shut its guest down. Two on one disk would destroy it.
  func isAnyLeft() -> Bool {
    let records = parts.run.records().all.filter {
      $0.role == HostChild.machine.rawValue && $0.pid != run?.process.pid
    }
    var busy = false
    for record in records {
      if parts.table.remains(of: record).state == .gone {
        parts.run.settle(record, parts.table)
      } else {
        busy = true
        reapLater(record)
      }
    }
    if busy { return true }
    guard run == nil else { return false }
    // Nobody can speak with a guest whose `xinu-vm` has gone. All that it still does is to hold the disk and the memory.
    let left = parts.place().disks.flatMap(parts.machines)
    for pid in left { parts.table.signal(pid, SIGKILL) }
    return !left.isEmpty
  }

  /// The guest runs in a process of the system, which is in none of our records and ends with ours. Before it has, the
  /// disk is open and the memory is not free.
  private func endMachine(on disks: [URL]) async {
    var looks = 0
    while true {
      let left = disks.flatMap(parts.machines)
      if left.isEmpty { return }
      looks += 1
      if looks > Self.machineLooks || run?.isForced == true {
        for pid in left { parts.table.signal(pid, SIGKILL) }
      }
      guard (try? await parts.clock.sleep(seconds: 1)) != nil else { return }
    }
  }

  /// `atEnd` is called once nothing runs on these disks any more, and before anything else may start on them.
  func follow(
    _ process: any RunningDaemon, _ record: ProcessRecord, on disks: [URL],
    atEnd: () -> Void = {}
  ) async {
    for await line in process.channel.lines {
      // A line that is no report says nothing.
      if let report = try? JSONDecoder().decode(Report.self, from: line) { take(report) }
    }
    await process.end(within: run?.patience ?? LinkKeeper.orderly, parts.clock)
    // The last signal may still be pending in the kernel.
    _ = await process.ended()
    await endMachine(on: disks)
    atEnd()
    if let run {
      run.limit?.cancel()
      last = (run.attempt, run.hasFailed || !run.mayEnd)
      if run.making != nil { lastMade = run.made }
    }
    run = nil
    parts.run.settle(record, parts.table)
    tellWaiting()
    for one in desk.asked.values { one.set(.refused(.failed)) }
    desk.looks = [:]
  }

  private func take(_ report: Report) {
    guard let attempt = run?.attempt else { return }
    if run?.making != nil { return takeMaking(report, attempt) }
    switch report {
    case .completed(attempt, let number):
      guard let current = run, number > current.completed, number <= current.issued else { return }
      run?.completed = number
    case .answered(attempt, let number, let answer):
      desk.asked[number]?.set(answer)
      return
    case .picture(attempt, let picture): return pass(picture, of: attempt)
    case .refused(attempt, let shares, let words):
      self.shares = shares.map { VmHost.Shares(rawValue: $0.rawValue) }
      // This start is over, so no later report takes the reason away.
      run?.hasFailed = true
      // Of what would be shared the checks speak.
      if shares.isEmpty { warning = words }
    case .stage(attempt, let stage, let os, let helper, let isResting, let inside):
      if let os, let files = run?.files, run?.observed != os {
        run?.observed = os
        do { try files.observe(os) } catch {
          warning = "The guest’s macOS version could not be saved."
          run?.hasFailed = true
          stop(attempt, byForce: false)
          return
        }
        if !files.mayRun(os, on: parts.hostOS) {
          warning = "\(Self.tooNew.prefix(1).uppercased())\(Self.tooNew.dropFirst())."
          run?.hasFailed = true
          if run?.mayEnd == false { stop(attempt, byForce: false) }
          return
        }
      }
      if let helper, run?.hasFailed == false {
        warning =
          helper == HelperKit.version
          ? nil
          : "The guest helper needs this build’s disk. If it cannot update, shut down and try again."
      }
      switch stage {
      case .failed: run?.hasFailed = true
      case .off: run?.mayEnd = true
      default:
        run?.stage = VmStatus.Stage(rawValue: stage.rawValue)
        run?.isResting = isResting
        // It has ended them all before that.
        if isResting { desk.looks = [:] }
        run?.inside = inside.map { VmInside($0) }
      }
    default: return
    }
    tellWaiting()
  }

  /// A stage report can predate the order even when it arrives afterwards.
  private func waits(_ attempt: Int, through number: Int) async {
    while let run, run.attempt == attempt, run.completed < number {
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
      if let asked {
        return VmStatus(
          attempt: asked.attempt, stage: asked.isMaking ? .making : .started, volumeFree: free)
      }
      return VmStatus(
        attempt: last?.attempt, stage: last?.hasFailed == true ? .failed : .off, volumeFree: free)
    }
    // Its place and its memory are free only once the process has ended, so until then it is not off.
    return VmStatus(
      attempt: run.attempt, stage: run.stage, volumeFree: free, resting: run.isResting,
      inside: run.inside, hostInUse: parts.host().map(\.inUse))
  }

  private func facts() throws -> VmHost {
    let place = parts.place()
    var volume: VmVolume?
    if place.kind == .open, let disk = place.disk {
      guard let used = Disk.used(at: disk), let free = Disk.free(at: disk) else {
        throw HelperFailure(.toolFailed, "the volume of this Mac does not say how full it is")
      }
      volume = VmVolume(used: used, free: free, reserved: Disk.reserved(at: disk))
    }
    guard let startFree = Disk.free(at: Disk.start) else {
      throw HelperFailure(.toolFailed, "the start disk does not say how full it is")
    }
    let (guest, info) = (place.guest, ProcessInfo.processInfo)
    let os = parts.hostOS
    let image = image.flatMap { isFresh($0.at) ? $0.os : nil }
    // Each by itself: in one expression the compiler gives up on their types.
    let attempt: Int? = run?.attempt ?? asked?.attempt ?? (isAnyLeft() ? 0 : nil)
    let copies: [VmHost.Copies] = (guest?.files.kept ?? []).map { .init(rawValue: $0.rawValue) }
    let guestFits: Bool? = guest?.files.runningOS.map { guest?.files.mayRun($0, on: os) == true }
    let hostInUse: Bool? = parts.host().map { !$0.guestMayRun }
    return VmHost(
      // On the computer of another person nothing of a guest is answered at all, so this one is the operator's own.
      role: .operator, guestSpace: guest?.space, attempt: attempt,
      memoryMb: Int(info.physicalMemory / (1024 * 1024)), place: place.kind,
      startDiskFree: startFree, volume: volume, diskBytes: guest?.files.diskBytes,
      liveHeld: guest?.files.held ?? 0,
      copies: copies,
      hostOs: "\(os.majorVersion).\(os.minorVersion).\(os.patchVersion)", imageOs: image,
      guestOs: guest?.files.runningOS,
      guestFits: guestFits, hostInUse: hostInUse, shares: shares)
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

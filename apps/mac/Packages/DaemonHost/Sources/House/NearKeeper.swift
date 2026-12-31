import Darwin
import Foundation
import HelperCore
import XinuProtocol

/// Starts and ends `xinu-near` when the daemon asks for it, and at no other time (R-631). Each speaks to one device at home
/// at one port, so there is one for each such device, four at most, each in a slot of its own. None is started a second time.
public actor NearKeeper: NamespaceHandling {
  static let slots = 1...4
  private static let startsPerSecond = 32
  private static let longestRequestMS = 10_000
  /// It has nothing to write down, so it goes at once.
  static let orderly: Double = 2
  static let afterKill: Double = 2
  /// How often the network is looked at while nobody says that it has changed.
  static let looks: Double = 30
  /// What one may write to the log, in bytes. It repeats what a device at home says, and the log of the daemon has an end.
  static let mostLogged = 256 * 1024

  public struct Parts: Sendable {
    /// How it is started for a port. Nil in a build that may not start it.
    var plan: @Sendable (_ port: Int) -> LaunchPlan?
    /// Checked once for each start, right before it. It reads every file of the app, and an act at home has three seconds.
    var isOurs: @Sendable () -> Bool
    var run: RunFolder
    var table: any ProcessTable
    var clock: any HostClock
    /// The network as it is now.
    var network: @Sendable () -> NetworkNow
    /// Another one in tests only.
    var launcher: any HouseLaunching

    public init(
      plan: @escaping @Sendable (_ port: Int) -> LaunchPlan?,
      isOurs: @escaping @Sendable () -> Bool,
      run: RunFolder, table: any ProcessTable, clock: any HostClock,
      network: @escaping @Sendable () -> NetworkNow, log: @escaping @Sendable (Data) -> Void
    ) {
      self.plan = plan
      self.isOurs = isOurs
      self.run = run
      self.table = table
      self.clock = clock
      self.network = network
      launcher = HouseLauncher(log: log, most: NearKeeper.mostLogged)
    }

    /// The daemon listens here while it waits for the program of this slot.
    func door(_ slot: Int) -> String {
      run.folder.appending(path: "near\(slot).sock").path(percentEncoded: false)
    }
  }

  private struct Order {
    let device: NearDevice
    let file: FileHandle
    let timeout: Task<Void, Never>
    func revoke() {
      timeout.cancel()
      // This shuts down the child's copy too, even if it has yet to read the handover.
      shutdown(file.fileDescriptor, SHUT_RDWR)
    }
  }

  private struct Here {
    let process: any RunningDaemon
    /// The network for which it was started.
    let mark: String
    let port: Int
    let word: String
    var lastID = 0
    var opening = false
    var order: Order?
    var starts: [Int] = []
    /// What it heard last of the ways out.
    var told: [String]?
    /// It is on its way out, because the network is another one.
    var isLeaving = false
  }

  private let parts: Parts
  private var running: [Int: Here] = [:]
  /// The daemon that this app runs now. No other program is given a way in.
  private var daemon: Int32?
  /// The end of what an earlier Xinu Host left behind. Nothing starts before it.
  private var earlier: Task<Bool, Never>?
  /// The start or the end that was asked for last in a slot. The next one there waits for it.
  private var last: [Int: Task<Void, Never>] = [:]

  public init(_ parts: Parts) { self.parts = parts }

  public func handle(_ method: HelperMethod, _ params: JSONValue) async throws -> JSONValue {
    switch method {
    case .nearStart:
      let asked = try fromJSON(NearStartParams.self, params)
      try await start(asked.slot, word: asked.word, port: asked.port, in: asked.mark)
    case .nearConnect:
      let asked = try fromJSON(NearConnectParams.self, params)
      let state = try await connect(asked)
      return try jsonValue(NearConnected(state: state))
    case .nearFinish:
      let asked = try fromJSON(NearFinishParams.self, params)
      finish(asked.slot, asked.word, asked.id)
    case .nearStop: try await stop(fromJSON(NearStopParams.self, params).slot)
    default: throw HelperFailure(.unsupported, "\(method.rawValue) is not in this build")
    }
    return .object(["ok": .bool(true)])
  }

  private func finish(_ slot: Int, _ word: String, _ id: Int) {
    guard let here = running[slot], here.word == word, here.lastID == id else { return }
    here.order?.revoke()
    running[slot]?.order = nil
  }

  /// The request comes from the daemon after the program is ready. Nothing the program writes can start a dial.
  private func connect(_ q: NearConnectParams) async throws -> NearConnected.State {
    let slot = q.slot
    guard let here = running[slot], here.word == q.word, here.lastID < q.id,
      !here.isLeaving, !here.opening, daemon != nil, !parts.run.isStopped
    else {
      throw HelperFailure(.conflict, "the request belongs to another start")
    }
    finish(slot, here.word, here.lastID)
    running[slot]?.lastID = q.id
    let now = NearDevice.nowMS
    let recent = here.starts.filter { $0 > now - 1000 }
    guard recent.count < Self.startsPerSecond, q.by > now, q.by <= now + Self.longestRequestMS
    else { return .noAnswer }
    running[slot]?.starts = recent + [now]
    running[slot]?.opening = true
    defer {
      if running[slot]?.word == q.word { running[slot]?.opening = false }
    }
    do {
      let device = try NearDevice(
        address: q.address, interface: q.interface, port: here.port,
        mark: here.mark, now: parts.network(), faces: SystemNetwork.interfaces(requireAll: true))
      let file = try await device.dial(by: q.by)
      guard let live = running[slot], live.word == q.word, live.lastID == q.id,
        live.process.pid == here.process.pid,
        !live.isLeaving, daemon != nil, !parts.run.isStopped,
        device.matches(file, now: parts.network())
      else { return .notHome }
      let left = q.by - NearDevice.nowMS
      guard left > 0 else { return .noAnswer }
      let expiry = Task {
        do { try await Task.sleep(for: .milliseconds(left)) } catch { return }
        self.finish(slot, q.word, q.id)
      }
      running[slot]?.order = Order(device: device, file: file, timeout: expiry)
      Self.handOver(file, id: q.id, to: live.process)
      return .connected
    } catch let refusal as NearDevice.Refusal {
      return refusal.state
    }
  }

  /// Node's JSON IPC envelope. Each descriptor is sent once. ACKs never cause a retry.
  static func handOver(_ file: FileHandle, id: Int, to process: any RunningDaemon) {
    let line = #"{"cmd":"NODE_HANDLE","type":"net.Socket","msg":{"id":\#(id)}}"#
    process.channel.send(Data(line.utf8), passing: file)
  }

  /// This is the daemon that runs from now on.
  func serves(_ daemon: Int32) { self.daemon = daemon }

  /// Something about the network is another now.
  func moved() { for slot in running.keys { look(slot) } }
  /// A program reaches nobody while the ways out are not known. So in any other network than its own that is what it hears,
  /// and it ends. While nobody can tell which one it is, it stays.
  private func look(_ slot: Int) {
    guard let here = running[slot] else { return }
    // Of one look, so no program ever hears of the routers of another network than its own.
    let now = parts.network()
    if let order = here.order, !order.device.matches(order.file, now: now) {
      finish(slot, here.word, here.lastID)
    }
    let (mark, all) = (now.mark, now.mark == here.mark ? now.waysOut : nil)
    if all != here.told {
      say(all, to: here.process)
      running[slot]?.told = all
    }
    guard let mark, mark != here.mark, !here.isLeaving else { return }
    running[slot]?.isLeaving = true
    Task { try? await self.inTurn(slot) { try await self.end(slot, here.process.pid) } }
  }
  private func say(_ waysOut: [String]?, to process: any RunningDaemon) {
    let all = waysOut.map { JSONValue.array($0.map { .string($0) }) } ?? .null
    guard let line = try? JSONEncoder().encode(JSONValue.object(["waysOut": all])) else { return }
    process.channel.send(line)
  }
  private func keepsLooking(_ slot: Int) async {
    while (try? await parts.clock.sleep(seconds: Self.looks)) != nil { look(slot) }
  }

  /// Ends what runs in this slot and starts one for this port, which finds the connection to the daemon open.
  func start(_ slot: Int, word: String, port: Int, in mark: String) async throws {
    guard Self.slots.contains(slot), 1...65_535 ~= port else {
      throw HelperFailure(.invalidArgument, "there is no such slot or port")
    }
    _ = try mayStart(port, in: mark)
    try await inTurn(slot) { try await self.begin(slot, port, word, mark) }
  }

  /// What has to be so when it is asked for, and again when it starts, the network last: all of it can change while the one
  /// before ends.
  private func mayStart(_ port: Int, in mark: String) throws -> (plan: LaunchPlan, daemon: Int32) {
    guard let plan = parts.plan(port) else {
      throw HelperFailure(.unsupported, "this build cannot reach a device at home for a connector")
    }
    guard !parts.run.isStopped else { throw HelperFailure(.conflict, "Xinu Bot was stopped") }
    guard let daemon else { throw HelperFailure(.conflict, "Xinu Bot is about to end") }
    guard parts.network().mark == mark else {
      throw HelperFailure(.conflict, "this is not the network that was asked for")
    }
    return (plan, daemon)
  }
  /// Once for all slots: what this Xinu Host has started itself is none of it.
  private func earlierHaveEnded() async -> Bool {
    let ending =
      earlier ?? Task { [parts] in await parts.run.endsEarlier(.near, parts.table, parts.clock) }
    earlier = ending
    let isOver = await ending.value
    if !isOver, earlier == ending { earlier = nil }
    return isOver
  }

  /// Fine too when nothing runs there.
  func stop(_ slot: Int) async throws {
    guard Self.slots.contains(slot) else {
      throw HelperFailure(.invalidArgument, "there is no such slot")
    }
    try await inTurn(slot) { try await self.end(slot) }
  }

  /// All of them, with the daemon or because there is none any more. None waits for another one.
  public func stop() async {
    daemon = nil
    await withTaskGroup(of: Void.self) { group in
      for slot in Self.slots { group.addTask { _ = try? await self.stop(slot) } }
    }
  }

  private func inTurn(_ slot: Int, _ work: @escaping @Sendable () async throws -> Void) async throws
  {
    let before = last[slot]
    let task = Task {
      await before?.value
      try await work()
    }
    last[slot] = Task { _ = await task.result }
    try await task.value
  }

  private func begin(_ slot: Int, _ port: Int, _ word: String, _ mark: String) async throws {
    try await end(slot)
    guard await earlierHaveEnded() else {
      throw HelperFailure(.conflict, "a program that ran before does not end")
    }
    // This one takes the longest, so what can change in the meantime is asked after it.
    guard parts.isOurs() else {
      throw HelperFailure(.toolFailed, "a part of Xinu Bot does not match its signature")
    }
    let (plan, by) = try mayStart(port, in: mark)
    let daemon = try HouseDoor.open(parts.door(slot), word: word, of: by)
    // The program has a copy of its own then.
    defer { close(daemon) }
    guard let process = try? parts.launcher.launch(plan, daemon: daemon) else {
      throw HelperFailure(.toolFailed, "the program for a device at home could not be started")
    }
    let record = try? parts.run.add(.near, process, parts.table)
    // Without its record Stop would not find it.
    if record == nil { process.signal(SIGKILL) }
    // The first line comes at once, also when it says that nothing is known: the program waits for it.
    let now = parts.network()
    let waysOut = now.mark == mark ? now.waysOut : nil
    running[slot] = Here(process: process, mark: mark, port: port, word: word, told: waysOut)
    say(waysOut, to: process)
    // It may have become another one while the program was started.
    look(slot)
    Task { await self.attend(process, slot, record) }
    if record == nil {
      throw HelperFailure(.toolFailed, "Xinu Host could not write down what it runs")
    }
  }

  /// Until it has ended. Whatever it writes to this app is thrown away: it has nothing to ask here, and no key of the house
  /// is given out on this way.
  private func attend(_ process: any RunningDaemon, _ slot: Int, _ record: ProcessRecord?) async {
    let looking = Task { await self.keepsLooking(slot) }
    for await _ in process.channel.lines {}
    _ = await process.ended()
    looking.cancel()
    if let record { parts.run.settle(record, parts.table) }
    if running[slot]?.process.pid == process.pid {
      running[slot]?.order?.revoke()
      running[slot] = nil
    }
  }

  /// Throws when it lives on. Nothing is started beside it then. `pid`: this one alone, and no later one.
  private func end(_ slot: Int, _ pid: Int32? = nil) async throws {
    guard let process = running[slot]?.process, pid == nil || pid == process.pid else { return }
    running[slot]?.isLeaving = true
    running[slot]?.order?.revoke()
    running[slot]?.order = nil
    process.signal(SIGTERM)
    guard await process.ends([(Self.orderly, SIGKILL), (Self.afterKill, nil)], parts.clock) else {
      throw HelperFailure(.conflict, "the program that ran in this slot does not end")
    }
    if running[slot]?.process.pid == process.pid {
      running[slot]?.order?.revoke()
      running[slot] = nil
    }
  }
}

import Darwin
import Foundation
import HelperCore
import XinuProtocol

/// Starts and ends `xinu-near` when the daemon asks for it, and at no other time (R-631). Each speaks to one device at home
/// at one port, so there is one for each such device, four at most, each in a slot of its own. None is started a second time.
public actor NearKeeper: NamespaceHandling {
  static let slots = 1...4
  /// It has nothing to write down, so it goes at once.
  static let orderly: Double = 2
  static let afterKill: Double = 2

  public struct Parts: Sendable {
    /// How it is started for a port. Nil in a build that may not start it.
    var plan: @Sendable (_ port: Int) -> LaunchPlan?
    /// Checked before each start.
    var isOurs: @Sendable () -> Bool
    var run: RunFolder
    var table: any ProcessTable
    var clock: any HostClock
    /// Another one in tests only.
    var launcher: any HouseLaunching

    public init(
      plan: @escaping @Sendable (_ port: Int) -> LaunchPlan?,
      isOurs: @escaping @Sendable () -> Bool,
      run: RunFolder, table: any ProcessTable, clock: any HostClock,
      log: @escaping @Sendable (Data) -> Void
    ) {
      self.plan = plan
      self.isOurs = isOurs
      self.run = run
      self.table = table
      self.clock = clock
      launcher = HouseLauncher(log: log)
    }

    /// The daemon listens here while it waits for the program of this slot.
    func door(_ slot: Int) -> String {
      run.folder.appending(path: "near\(slot).sock").path(percentEncoded: false)
    }
  }

  private let parts: Parts
  private var running: [Int: any RunningDaemon] = [:]
  /// The start or the end that was asked for last in a slot. The next one there waits for it.
  private var last: [Int: Task<Void, Never>] = [:]
  /// The routers of this network, or nil when they are not known. A program hears of them before anything else.
  private var waysOut: [String]?

  public init(_ parts: Parts) { self.parts = parts }

  public func handle(_ method: HelperMethod, _ params: JSONValue) async throws -> JSONValue {
    switch method {
    case .nearStart:
      let asked = try fromJSON(NearStartParams.self, params)
      try await start(asked.slot, word: asked.word, port: asked.port)
    case .nearStop: try await stop(fromJSON(NearStopParams.self, params).slot)
    default: throw HelperFailure(.unsupported, "\(method.rawValue) is not in this build")
    }
    return .object(["ok": .bool(true)])
  }

  /// From now on these are the ways out of this network. Only the programs hear of it: no log and no daemon.
  func leaves(by waysOut: [String]?) {
    guard waysOut != self.waysOut else { return }
    self.waysOut = waysOut
    for process in running.values { sayWaysOut(process) }
  }
  private func sayWaysOut(_ process: any RunningDaemon) {
    let all = waysOut.map { JSONValue.array($0.map { .string($0) }) } ?? .null
    guard let line = try? JSONEncoder().encode(JSONValue.object(["waysOut": all])) else { return }
    process.channel.send(line)
  }

  /// Ends what runs in this slot and starts one for this port, which finds the connection to the daemon open.
  func start(_ slot: Int, word: String, port: Int) async throws {
    guard Self.slots.contains(slot), 1...65_535 ~= port else {
      throw HelperFailure(.invalidArgument, "there is no such slot or port")
    }
    guard let plan = parts.plan(port) else {
      throw HelperFailure(.unsupported, "this build cannot reach a device at home for a connector")
    }
    try await inTurn(slot) { try await self.begin(slot, plan, word) }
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
    await withTaskGroup { group in
      for slot in Self.slots { group.addTask { try? await self.stop(slot) } }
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

  private func begin(_ slot: Int, _ plan: LaunchPlan, _ word: String) async throws {
    try await end(slot)
    // Looked at after the wait: a Stop of the owner may have come meanwhile.
    guard !parts.run.isStopped else { throw HelperFailure(.conflict, "Xinu Bot was stopped") }
    guard parts.isOurs() else {
      throw HelperFailure(.toolFailed, "a part of Xinu Bot does not match its signature")
    }
    let daemon = try HouseDoor.open(parts.door(slot), word: word)
    // The program has a copy of its own then.
    defer { close(daemon) }
    guard let process = try? parts.launcher.launch(plan, daemon: daemon) else {
      throw HelperFailure(.toolFailed, "the program for a device at home could not be started")
    }
    let record = parts.run.add(.near, process, parts.table)
    // Without its record Stop would not find it.
    if record == nil { process.signal(SIGKILL) }
    running[slot] = process
    sayWaysOut(process)
    Task { await self.attend(process, slot, record) }
    if record == nil {
      throw HelperFailure(.toolFailed, "Xinu Host could not write down what it runs")
    }
  }

  /// Until it has ended. Whatever it writes to this app is thrown away: it has nothing to ask here, and no key of the house
  /// is given out on this way.
  private func attend(_ process: any RunningDaemon, _ slot: Int, _ record: ProcessRecord?) async {
    for await _ in process.channel.lines {}
    _ = await process.ended()
    if let record { parts.run.settle(record, parts.table) }
    if running[slot]?.pid == process.pid { running[slot] = nil }
  }

  /// Throws when it lives on. Nothing is started beside it then.
  private func end(_ slot: Int) async throws {
    guard let process = running[slot] else { return }
    process.signal(SIGTERM)
    guard await process.ends([(Self.orderly, SIGKILL), (Self.afterKill, nil)], parts.clock) else {
      throw HelperFailure(.conflict, "the program that ran in this slot does not end")
    }
    if running[slot]?.pid == process.pid { running[slot] = nil }
  }
}

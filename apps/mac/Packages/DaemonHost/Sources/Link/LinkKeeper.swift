import Darwin
import Foundation
import HelperCore
import LinkCore
import Synchronization
import XinuProtocol
import XinuSigning

/// Keeps `xinu-link` running beside the daemon (R-351). Its end costs the link and never the daemon, and it is started
/// again for as long as Xinu Bot runs, since the owner may have no other way to this Mac.
public actor LinkKeeper {
  /// So many starts within the window. After that there is one each minute, since the owner may have no other way here.
  static let mostStarts = 5
  static let rest: Double = 60
  static let window: Double = 10 * 60
  /// Before the second start, the third and so on.
  static let pauses: [Double] = [0, 1, 2, 4]
  /// How long it has to end by itself, and then after each signal.
  static let orderly: Double = 2
  /// It writes at least every ten seconds. So many looks of ten seconds without a line, and it hangs. A Mac that slept
  /// has at most one look behind it when it wakes.
  static let looks = 3
  /// How long a relay that the owner wants to use may take to lead back here.
  static let trial: Double = 25
  /// For the answer to a dial. The program itself gives up sooner.
  static let dialling: Double = 8

  public struct Parts: Sendable {
    /// The program in the app.
    public var program: String
    public var data: URL
    /// Checked before each start.
    public var isOurs: @Sendable () -> Bool
    public var state: StateBox
    public var secrets: Secrets
    public var commands: any CommandRunner
    public var run: RunFolder
    public var table: any ProcessTable
    public var clock: any HostClock
    /// A port of this Mac that stands for the network, in tests only.
    var loopback: UInt16?
    /// Another launcher, in tests only.
    var launcher: (any DaemonLaunching)?

    public init(
      program: String, data: URL, isOurs: @escaping @Sendable () -> Bool, state: StateBox,
      secrets: Secrets, commands: any CommandRunner, run: RunFolder, table: any ProcessTable,
      clock: any HostClock
    ) {
      self.program = program
      self.data = data
      self.isOurs = isOurs
      self.state = state
      self.secrets = secrets
      self.commands = commands
      self.run = run
      self.table = table
      self.clock = clock
    }

    var gateway: String { run.folder.appending(path: "gateway.sock").path(percentEncoded: false) }
    var pairing: String { run.folder.appending(path: "pairing.sock").path(percentEncoded: false) }
  }

  private enum Build {
    case unknown, with, without
    /// The program gave no answer yet, or a file of the app was changed. It is asked again.
    case silent
  }

  private struct Seen {
    var build = Build.unknown
    var health = LinkHealth.waiting
    var id: LinkKey?
    /// Our relay, as the daemon names it.
    var own: LinkOwn?
    /// What the daemon said last of the relays.
    var view: LinkView?
  }

  private let parts: Parts
  private let launcher: any DaemonLaunching
  /// What others read without waiting.
  private let seen = Mutex(Seen())
  /// The daemon's last word on who may call. Before the first one nothing is started: it also says that the daemon serves.
  private var list: LinkAdmitParams?
  private var process: (any RunningDaemon)?
  private var loop: Task<Void, Never>?
  private var starts: [Date] = []
  /// Looks without a line of the program that runs.
  private var quiet = 0
  /// The dials that wait for their answer, by number.
  private var dials: [Int: Once<Bool>] = [:]
  private var dialled = 0
  /// Asks again later: for the library, or for a relay that could be written down.
  private var later: [Later: Task<Void, Never>] = [:]
  private enum Later { case look, choice, word }
  /// How the program that runs stands with the relays, and what ours has sent this month.
  private var standing = LinkReport.State()
  private var month: LinkMonth?
  private var teller: (@Sendable (LinkSeen) async throws -> LinkView)?
  private var telling: Task<Void, Never>?
  private var isDue = false
  /// Relays that are being tried, by number.
  private var trials: [Int: Once<Bool>] = [:]
  private var lastTrial = 0
  /// The end that is under way, and of which process.
  private var ending: (pid: Int32, task: Task<Void, Never>)?

  public init(_ parts: Parts) {
    self.parts = parts
    let (program, data) = (parts.program, parts.data)
    let (sockets, loopback) = ([parts.gateway, parts.pairing], parts.loopback)
    launcher =
      parts.launcher
      ?? Launcher(
        plan: { _ in
          LinkSandbox.plan(program: program, sockets: sockets, data: data, loopback: loopback)
        },
        // It writes nothing by itself. What the library says may name an address or a key (rule 12).
        log: { _ in })
    if parts.state.now.isolated == true { seen.withLock { $0.health = .isolated } }
  }

  /// Whether this build has the library. Until it does, the daemon is reached as before the link. A program that gives
  /// no answer counts as one that has it, so that a busy Mac opens no other way in.
  public nonisolated var isBuilt: Bool {
    seen.withLock { $0.build == .with || $0.build == .silent }
  }
  /// Nil in a build without the library.
  public nonisolated var health: LinkHealth? {
    seen.withLock { seen in
      switch seen.build {
      case .with: seen.health
      case .silent: seen.health == .isolated ? .isolated : .blocked
      case .unknown, .without: nil
      }
    }
  }

  /// Asks the program, before the daemon starts for the first time. Without an answer it is asked again, here twice and
  /// then every minute.
  public func look() async {
    for pause in [0.0, 1, 2] {
      if pause > 0 { try? await parts.clock.sleep(seconds: pause) }
      if await asked() { return }
    }
    seen.withLock { $0.build = .silent }
    guard later[.look] == nil else { return }
    later[.look] = Task {
      while (try? await parts.clock.sleep(seconds: Self.rest)) != nil {
        guard await self.asked() else { continue }
        self.later[.look] = nil
        return self.start()
      }
    }
  }

  /// False when there was no answer. Only one exit code says that the library is missing.
  private func asked() async -> Bool {
    guard parts.isOurs() else { return false }
    let answer = await parts.commands.run(parts.program, [LinkExit.check])
    let build: Build? =
      switch answer?.status {
      case LinkExit.done: .with
      case LinkExit.notBuilt: .without
      default: nil
      }
    if let build { seen.withLock { $0.build = build } }
    return build != nil
  }

  /// What the code for a new phone says of the way to this Mac. Nil in a build without the library.
  public nonisolated func place() throws -> LinkPlace? {
    guard let health else { return nil }
    guard health == .on, let known else { throw notYet(health) }
    return known
  }

  /// The key of this Mac and its relays, also while none of them can be reached.
  private nonisolated var known: LinkPlace? {
    let relays = relays
    guard let id = seen.withLock({ $0.id }), !relays.isEmpty else { return nil }
    return LinkPlace(id: id, relays: relays, choice: choice)
  }

  /// Whoever reads it here dials by it from the first call on, before the daemon could say it.
  private nonisolated var choice: LinkChoice? {
    let (view, own) = seen.withLock { ($0.view, $0.own) }
    let choice = own?.only == true ? .own : view?.choice
    return choice == .auto ? nil : choice
  }

  /// On, and yet without its key or its relay: that lasts for a moment.
  private nonisolated func notYet(_ health: LinkHealth) -> HelperFailure {
    HelperFailure(.conflict, (health == .on ? .starting : health).sentence)
  }

  /// The free one, and ours when there is one.
  private nonisolated var relays: [LinkRelay] {
    let own = seen.withLock { $0.own?.url }
    return [
      parts.state.now.freeRelay.map { LinkRelay(kind: .free, url: $0) },
      own.map { LinkRelay(kind: .own, url: $0) },
    ].compactMap(\.self)
  }

  /// The owner's choice, the relays and the month of ours, as the daemon said them last.
  public nonisolated var view: LinkView? { seen.withLock { $0.view } }

  /// The daemon is told through `teller` how it stands, and answers with what holds.
  func tells(_ teller: @escaping @Sendable (LinkSeen) async throws -> LinkView) {
    self.teller = teller
  }

  func took(_ view: LinkView) { seen.withLock { $0.view = view } }

  /// Whether the relay of that kind leads back to this Mac, tried now and as a stranger would find out (rule 17).
  func leads(over kind: LinkRelay.Kind) async -> Bool {
    guard process != nil, let relay = relays.first(where: { $0.kind == kind }) else {
      return false
    }
    lastTrial += 1
    let (n, answer) = (lastTrial, Once<Bool>())
    trials[n] = answer
    send(LinkOrder(probe: .init(n: n, relay: relay)))
    let timer = Task { [clock = parts.clock] in
      if (try? await clock.sleep(seconds: Self.trial)) != nil { answer.set(false) }
    }
    let leads = await answer.wait()
    timer.cancel()
    trials[n] = nil
    return leads ?? false
  }

  /// One call at a time, and always how it stands when it goes out. The daemon answers a list of its own to what is new
  /// to it, and nothing to what it knows. One that ended is told after its next list.
  private func tell() {
    guard let teller else { return }
    later[.word]?.cancel()
    later[.word] = nil
    isDue = true
    guard telling == nil else { return }
    telling = Task {
      while self.isDue {
        self.isDue = false
        let now = LinkSeen(
          free: self.parts.state.now.freeRelay, freeOn: self.standing.free == true,
          ownOn: self.standing.own == true, ownRefused: self.standing.refused,
          clockOff: self.standing.clockOff, own: self.list?.own?.url, month: self.month)
        if let view = try? await teller(now) {
          self.took(view)
        } else if !self.isDue {
          self.tellLater()
        }
      }
      self.telling = nil
    }
  }

  /// The daemon did not take it: it may be about to start, or be busy. Nothing else would tell it before the next change.
  private func tellLater() {
    later[.word]?.cancel()
    later[.word] = Task {
      guard (try? await parts.clock.sleep(seconds: Self.rest)) != nil, self.list != nil else {
        return
      }
      self.tell()
    }
  }

  /// `system.link_admit`: the whole list, as the daemon has it now. With `off` nothing answers behind the link, so it
  /// ends, until a list without it comes.
  public func admit(_ list: LinkAdmitParams) async {
    if let why = list.off {
      self.list = nil
      show(.off(why))
      await end()
      // Wanted again meanwhile.
      return start()
    }
    if list.own?.url != self.list?.own?.url { month = nil }
    self.list = list
    seen.withLock { $0.own = list.own }
    send(LinkOrder(allow: list))
    start()
    tell()
  }

  /// `system.link_dial`: where a new Mac finds this one from now on, once it has answered there. Nil when it did not. Its
  /// key is on the list already, for the pairing routes alone. A relay that is out for the moment does not count: they
  /// have found each other, and a phone that is to scan a code has not.
  public func dial(_ to: OfferedLink) async throws -> LinkPlace? {
    guard process != nil else { return nil }
    dialled += 1
    let (n, answer) = (dialled, Once<Bool>())
    dials[n] = answer
    let late = Task { [clock = parts.clock] in
      if (try? await clock.sleep(seconds: Self.dialling)) != nil { answer.set(false) }
    }
    defer {
      late.cancel()
      dials[n] = nil
    }
    send(LinkOrder(dial: .init(n: n, to: to)))
    guard await answer.wait() == true else { return nil }
    guard let known else { throw notYet(health ?? .starting) }
    return known
  }

  /// Ends the link and keeps it off, over restarts too (SEC-129). Access is cut also when that could not be written down.
  public func isolate() async throws {
    let kept = Result { try parts.state.change { $0.isolated = true } }
    show(.isolated)
    await end()
    try kept.get()
  }

  public func rejoin() throws {
    try parts.state.change { $0.isolated = nil }
    show(.waiting)
    starts = []
    start()
  }

  private var isDown: Bool { starts.count >= Self.mostStarts }
  private func forgetOldStarts() {
    let now = parts.clock.now()
    starts.removeAll { now.timeIntervalSince($0) >= Self.window }
  }

  /// With the daemon, before Xinu Host ends or everything is stopped.
  public func stop() async {
    list = nil
    await end()
    if parts.state.now.isolated != true { show(.waiting) }
  }

  private var isWanted: Bool {
    list != nil && seen.withLock { $0.build == .with && $0.health != .isolated }
      && !parts.run.isStopped
  }

  private func start() {
    guard loop == nil, isWanted else { return }
    loop = Task {
      await self.keep()
      self.loop = nil
      // Wanted again while the last one ended.
      if !Task.isCancelled { self.start() }
    }
  }

  private func end() async {
    let running = loop
    running?.cancel()
    if let process { await quit(process) }
    await running?.value
  }

  private func keep() async {
    // Starts that came to nothing, one after the other: they are no fault of the program.
    var blocked = 0
    while isWanted && !Task.isCancelled {
      let didRun = await runOnce()
      guard isWanted && !Task.isCancelled else { return }
      forgetOldStarts()
      blocked = didRun ? 0 : blocked + 1
      show(!didRun ? .blocked : isDown ? .down : .starting)
      let pause =
        didRun
        ? isDown ? Self.rest : Self.pauses[min(max(starts.count, 1), Self.pauses.count) - 1]
        : blocked < Self.pauses.count ? Self.pauses[blocked] : Self.rest
      if pause > 0 { guard (try? await parts.clock.sleep(seconds: pause)) != nil else { return } }
    }
  }

  /// Until the program has ended. False when there was none: the Keychain is locked, or a file of the app was changed.
  private func runOnce() async -> Bool {
    guard parts.isOurs(), let key = try? parts.secrets.linkKey() else { return false }
    forgetOldStarts()
    if !isDown { show(.starting) }
    guard let process = try? launcher.launch() else { return false }
    starts.append(parts.clock.now())
    self.process = process
    quiet = 0
    var record: ProcessRecord?
    if case .there(let facts) = parts.table.look(process.pid) {
      let new = ProcessRecord(
        pid: process.pid, facts, role: "link", group: true, boot: parts.table.boot())
      if (try? parts.run.add(new)) != nil { record = new }
    }
    // Without its record Stop would not find it.
    if record == nil { process.signal(SIGKILL) }
    let relay = parts.state.now.freeRelay
    send(
      LinkOrder(
        start: .init(key: base64url(key), gateway: parts.gateway, pairing: parts.pairing),
        allow: list, relays: relay.map { [LinkRelay(kind: .free, url: $0)] },
        choose: relay == nil ? true : nil))
    let watch = Task { await self.watch(process) }
    for await line in process.channel.lines {
      // A line that is no report says nothing.
      if let report = try? JSONDecoder().decode(LinkReport.self, from: line) { take(report) }
    }
    watch.cancel()
    await quit(process)
    self.process = nil
    standing = .init()
    for trial in trials.values { trial.set(false) }
    for answer in dials.values { answer.set(false) }
    tell()
    if let record { parts.run.settle(record, parts.table) }
    return true
  }

  /// One that hangs still has its process and its channel, and nobody gets through. Its end brings the next start.
  private func watch(_ process: any RunningDaemon) async {
    while quiet < Self.looks {
      guard (try? await parts.clock.sleep(seconds: LinkReport.pace)) != nil else { return }
      quiet += 1
    }
    await quit(process)
  }

  private func take(_ report: LinkReport) {
    quiet = 0
    if let ready = report.ready { seen.withLock { $0.id = ready.id } }
    if let state = report.state {
      show(state.free == true || state.own == true ? .on : .noRelay)
      let isNews =
        (state.free, state.own, state.refused, state.clockOff)
        != (standing.free, standing.own, standing.refused, standing.clockOff)
      standing = state
      if isNews { tell() }
    }
    if let month = report.month, report.monthOf == nil || report.monthOf == list?.own?.url {
      self.month = month
      tell()
    }
    if let probed = report.probed { trials[probed.n]?.set(probed.answers) }
    if let one = report.dialled { dials[one.n]?.set(one.answers) }
    if let chosen = report.chosen, chosen.kind == .free {
      // Not kept, it would be another one at the next start, and no phone would find this Mac there.
      guard (try? parts.state.change { $0.freeRelay = chosen.url }) != nil else {
        return chooseLater()
      }
      send(LinkOrder(relays: [chosen]))
      tell()
    }
  }

  private func chooseLater() {
    later[.choice]?.cancel()
    later[.choice] = Task {
      guard (try? await parts.clock.sleep(seconds: Self.rest)) != nil,
        self.parts.state.now.freeRelay == nil
      else { return }
      self.send(LinkOrder(choose: true))
    }
  }

  /// Isolated is the owner's word, and only the owner takes it back.
  private func show(_ health: LinkHealth) {
    let isIsolated = parts.state.now.isolated == true
    seen.withLock { seen in
      if !isIsolated || health == .isolated { seen.health = health }
    }
  }

  private func send(_ order: LinkOrder) {
    guard let process, let line = try? JSONEncoder().encode(order) else { return }
    process.channel.send(line)
  }

  /// Whoever asks second waits for the same end, so that no signal goes out twice.
  private func quit(_ process: any RunningDaemon) async {
    if let ending, ending.pid == process.pid { return await ending.task.value }
    let clock = parts.clock
    // Also when whoever asks for the end was cancelled: the end itself goes on.
    let task = Task { await Self.end(process, clock) }
    ending = (process.pid, task)
    await task.value
  }

  /// It ends by itself once its channel is closed.
  private static func end(_ process: any RunningDaemon, _ clock: any HostClock) async {
    process.channel.close(.exit)
    let ended = Task { await process.ended() }
    for signal in [SIGTERM, SIGKILL, nil] as [Int32?] {
      let isOver = Once<Bool>()
      let waiting = Task {
        _ = await ended.value
        isOver.set(true)
      }
      let timer = Task {
        if (try? await clock.sleep(seconds: orderly)) != nil { isOver.set(false) }
      }
      let result = await isOver.wait()
      timer.cancel()
      waiting.cancel()
      if result == true { return }
      if let signal { process.signal(signal) }
    }
  }
}

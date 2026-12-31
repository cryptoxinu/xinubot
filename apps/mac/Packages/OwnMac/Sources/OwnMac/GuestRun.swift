import Foundation
import HostLine
import MacCore

/// The machine of the framework, or one that a test plays.
@MainActor public protocol GuestMachine: AnyObject, GuestPorts {
  func start() async throws
  /// The processors stand still.
  func halt() async throws
  /// And they go on.
  func goOn() async throws
  /// A connection to a port inside the guest. Nil while nobody listens there.
  func call(port: UInt32) async -> Int32?
  /// Its screen in a window that nobody sees. Nil: there is none to be had.
  func openScreen() -> (any GuestScreen)?
}

/// What `xinu-vm` does with its one guest (L60, rules 7, 8, 11 and 12; R-586, points 4 to 6). Its own end is the end of the
/// guest, so whatever cannot be done in order is done by leaving.
@MainActor public final class GuestRun {
  /// So far may the guest's clock be off while its programs have a way out.
  static let clockMayBeOff = 5_000
  static let clockEvery: Double = 10 * 60
  static let callEvery: Double = 1
  static let callsAtEnd = 5
  /// It speaks each minute. Whoever has said nothing for longer than this is called anew.
  static let silence: Double = 90
  static let silenceEvery: Double = 10
  /// Of the helper's lines in ten seconds. It sends one when something changes, and whatever owns the guest can send more.
  static let mostLines = 100
  static let linesIn = 10_000
  /// Between two reports that only the guest's own words have brought: Xinu Host has other work.
  static let reportEvery: Double = 1
  /// To shut down in order.
  static let shutdown: Double = 60

  public struct Parts {
    /// `ended` is called when the guest stops by itself. True: with a fault.
    public var make:
      @MainActor (
        _ set: URL, _ kit: URL?, _ size: GuestSize, _ ended: @escaping @MainActor (Bool) -> Void
      ) throws -> any GuestMachine
    public var clock: any HostClock
    public var report: @MainActor (Report) -> Void
    /// Ends this program.
    public var leave: @MainActor () -> Void
    /// Why something of the framework failed, for whoever looks for it later. The daemon hears only that it did.
    public var log: @MainActor (String) -> Void

    public init(
      make:
        @escaping @MainActor (
          _ set: URL, _ kit: URL?, _ size: GuestSize,
          _ ended: @escaping @MainActor (Bool) -> Void
        ) throws -> any GuestMachine,
      clock: any HostClock, report: @escaping @MainActor (Report) -> Void,
      leave: @escaping @MainActor () -> Void, log: @escaping @MainActor (String) -> Void
    ) {
      self.make = make
      self.clock = clock
      self.report = report
      self.leave = leave
      self.log = log
    }
  }

  private enum State {
    case empty, starting, running, resting
    /// It is on its way out and gets nothing any more.
    case closing
    case gone
  }

  private let parts: Parts
  private var state = State.empty
  private var machine: (any GuestMachine)?
  private var desk: GuestDesk?
  private var work: GuestWork?
  private var needsWork = false
  private var changingHands: Task<Void, Never>?
  private var progress = GuestProgress(attempt: 0)
  private var told: Report?
  private var way = ""
  /// Of this start or wake, until the clock is right and the relay has it.
  private var credential: ProxyCredential?
  private var relay: Relay?
  /// The way out of the programs in the account for work, open together with that one.
  private var workRelay: Relay?
  private var helper: LineChannel?
  /// The helper that speaks now was told that the way is open.
  private var hasSaidWay = false
  /// What the helper that speaks now was told to show at `LinkPort.desk`. Each connection and each wake has another one.
  private var value: String?
  /// Seconds since a helper has spoken, while the guest is awake.
  private var quiet: Double = 0
  /// A report has just gone out, and the next one waits.
  private var isHoldingBack = false
  /// The processors stand still, also when an order came in between.
  private var isStill = false
  private var transition = 0

  private func nextTransition() -> Int {
    transition += 1
    return transition
  }

  private func completed(_ number: Int) {
    parts.report(.completed(attempt: progress.attempt, number: number))
  }
  /// One thing at a time is done with the machine.
  private var last: Task<Void, Never>?

  public init(_ parts: Parts) { self.parts = parts }

  public func take(_ order: Order) {
    if case .start(let attempt, let folder, let size, let way, let proxy, let kit) = order {
      guard state == .empty else { return }
      self.way = way
      credential = proxy
      progress = GuestProgress(attempt: attempt, kit: kit == nil ? nil : HelperKit.version)
      let files = GuestFolder(root: URL(filePath: folder, directoryHint: .isDirectory))
      return start(files.live, kit.map { URL(filePath: $0) }, size)
    }
    switch order {
    case .rest(progress.attempt): rest()
    case .wake(progress.attempt, let proxy): wake(proxy)
    case .pause(progress.attempt): close(isPause: true)
    case .stop(progress.attempt): close(isPause: false)
    case .desk(progress.attempt, let number, let ask): answer(number, ask)
    case .shown(progress.attempt, let look): desk?.shown(look)
    // Another attempt is nobody here.
    default: return
    }
  }

  /// While its processors stand still, nothing is shown and nothing asked.
  private func answer(_ number: Int, _ ask: DeskAsk) {
    let attempt = progress.attempt
    let answered: @MainActor (DeskAnswer) -> Void = { [parts] in
      parts.report(.answered(attempt: attempt, number: number, answer: $0))
    }
    guard state == .running, let desk, let work else { return answered(.refused(.conflict)) }
    switch ask {
    case .work, .workFile, .dropWorkFile:
      if !needsWork {
        needsWork = true
        if let helper, let value { send(HostWord(desk: value, work: true), to: helper) }
      }
      work.take(ask, answered)
    case .freeze(let gen, let isFrozen):
      changingHands = Task { [before = changingHands] in
        await before?.value
        guard state == .running else { return answered(.refused(.conflict)) }
        let previous = desk.frozen
        // Neither hand can resume while the guest is still changing over.
        let result = desk.freeze(gen, true, notify: false)
        guard result == .done else { return answered(result) }
        let confirmed = await work.freeze(isFrozen, required: needsWork)
        _ = desk.freeze(gen, confirmed == .done ? isFrozen : previous)
        answered(confirmed)
      }
    default: desk.take(ask, answered)
    }
  }

  /// The channel reader is independent of the main actor. Give orderly shutdown its usual grace.
  public nonisolated static func waitForParentLoss(
    clock: any HostClock, lost: @Sendable () -> Bool
  ) async throws {
    while !lost() { try await clock.sleep(seconds: 1) }
    try await clock.sleep(seconds: 75)
  }

  /// Nobody is there any more who could give an order. It returns once the guest is off.
  public func alone() async {
    close(isPause: false)
    await last?.value
  }

  static let foreign =
    "Apple’s framework does not run this guest on this Mac. Update this Mac, or make the guest anew."

  private func start(_ set: URL, _ kit: URL?, _ size: GuestSize) {
    let made: any GuestMachine
    do {
      made = try parts.make(set, kit, size) { [weak self] in self?.end($0 ? .failed : .off) }
    } catch ConfigurationFault.shares(let shares) {
      parts.report(
        .refused(
          attempt: progress.attempt, shares: shares, words: "something of this Mac would be shared")
      )
      return end(.failed)
    } catch ConfigurationFault.model {
      parts.report(.refused(attempt: progress.attempt, shares: [], words: Self.foreign))
      return end(.failed)
    } catch {
      return fail("could not be put together", error)
    }
    machine = made
    let attempt = progress.attempt
    desk = GuestDesk(
      machine: made, clock: parts.clock,
      show: { [parts] in parts.report(.picture(attempt: attempt, picture: $0)) })
    work = GuestWork(machine: made, clock: parts.clock)
    state = .starting
    tell()
    Task {
      do { try await made.start() } catch { return fail("did not start", error) }
      guard state == .starting else { return }
      state = .running
      Task { await talk(with: made) }
      Task { await keepTime() }
      Task { await listenForSilence() }
    }
  }

  /// The way out is closed here and now. The rest follows as soon as the machine can.
  private func rest() {
    let number = nextTransition()
    closeWay()
    closeDesk()
    then { [self] in
      if state == .resting { return completed(number) }
      guard state == .running, let machine else { return }
      // A wake that stood in the row before this has brought a credential since.
      closeWay()
      closeDesk()
      do { try await machine.halt() } catch { return fail("did not rest", error) }
      isStill = true
      guard state == .running else { return }
      state = .resting
      progress.rested()
      tell()
      completed(number)
    }
  }

  private func wake(_ proxy: ProxyCredential?) {
    let number = nextTransition()
    then { [self] in
      guard state == .running || state == .resting, let machine else { return }
      if state == .resting {
        do { try await machine.goOn() } catch { return fail("did not wake", error) }
        isStill = false
        guard state == .resting else { return }
        state = .running
      }
      closeWay()
      credential = proxy
      (quiet, isHoldingBack) = (0, false)
      progress.woke()
      tell()
      completed(number)
      sayTime()
      sayValue()
    }
  }

  /// `isPause`: it stands still first, and goes on only to shut down.
  private func close(isPause: Bool) {
    closeWay()
    closeDesk()
    guard state == .running || state == .resting else {
      // It cannot be asked for anything yet.
      if state == .starting || state == .empty { end(.off) }
      return
    }
    let number = isPause ? nextTransition() : nil
    state = .closing
    then { [self] in
      guard state == .closing, let machine else { return }
      do {
        if isPause && !isStill {
          try await machine.halt()
          isStill = true
        }
        if let number {
          progress.rested()
          tell()
          completed(number)
        }
        if isStill { try await machine.goOn() }
        isStill = false
      } catch { return end(.off) }
      guard state == .closing else { return }
      // It may just be calling again. One that nobody hears cannot be asked.
      for _ in 0..<Self.callsAtEnd where helper == nil {
        try? await parts.clock.sleep(seconds: Self.callEvery)
      }
      guard let helper else { return end(.off) }
      send(HostWord(stop: true), to: helper)
      try? await parts.clock.sleep(seconds: Self.shutdown)
      end(.off)
    }
  }

  private func then(_ work: @escaping @MainActor () async -> Void) {
    let before = last
    last = Task {
      await before?.value
      await work()
    }
  }

  private func fail(_ what: String, _ why: any Error) {
    if state != .gone { parts.log("the guest \(what): \(why)") }
    end(.failed)
  }

  private func end(_ stage: Stage) {
    guard state != .gone else { return }
    state = .gone
    closeWay()
    closeDesk()
    helper?.close(.exit)
    parts.report(
      .stage(
        attempt: progress.attempt, stage: stage, os: progress.word?.os,
        helper: progress.word?.helper, isResting: false, inside: nil))
    parts.leave()
  }

  private func closeWay() {
    relay?.close()
    relay = nil
    workRelay?.close()
    workRelay = nil
    credential = nil
    hasSaidWay = false
  }

  private func closeDesk() {
    value = nil
    desk?.rest()
    work?.rest()
  }

  /// Until the clock of the guest is right no program in it has a way out, as certificates are judged by it.
  /// An older helper is about to give its place to another one, which is the one to ask.
  private func openWay() {
    guard state == .running, progress.hasRightHelper, let machine else { return }
    if relay == nil, let credential {
      let made = Relay(way: way, credential: credential) { [weak self] in
        Task { @MainActor in self?.answered() }
      }
      relay = made
      made.attach(to: machine)
      let other = Relay(way: way, credential: nil)
      workRelay = other
      other.attach(to: machine, at: LinkPort.relayWork)
    }
    guard relay != nil, !hasSaidWay, let helper else { return }
    hasSaidWay = true
    send(HostWord(way: true), to: helper)
  }

  private func answered() {
    // One that was closed meanwhile says nothing about the way that is open now.
    guard let relay, relay.answered > 0, hasSaidWay, !progress.hasRelayAnswered else { return }
    progress.hasRelayAnswered = true
    // At once: somebody waits for it, and it comes only once for each connection of the helper.
    tell()
  }

  /// Keeps a connection to the guest's helper, which comes up with macOS inside.
  private func talk(with machine: any GuestMachine) async {
    while state != .gone {
      if state != .resting, let end = await machine.call(port: LinkPort.helper) {
        let channel = LineChannel(descriptor: end, longest: GuestWord.longest)
        helper = channel
        quiet = 0
        sayTime()
        sayValue()
        await listen(to: channel)
        helper = nil
        lost()
      }
      guard (try? await parts.clock.sleep(seconds: Self.callEvery)) != nil else { return }
    }
  }

  private func listen(to channel: LineChannel) async {
    var (count, since) = (0, parts.clock.millis())
    for await line in channel.lines {
      let now = parts.clock.millis()
      if !(0..<Self.linesIn).contains(now - since) { (count, since) = (0, now) }
      count += 1
      guard count <= Self.mostLines else { return channel.close(.exit) }
      heard(line)
    }
  }

  /// Whatever the helper has said does not count without it. The next one has to say it again, and ask for the page.
  private func lost() {
    value = nil
    desk?.trust(nil)
    work?.trust(nil)
    guard state == .running else { return }
    hasSaidWay = false
    progress.forget()
    tellSoon()
  }

  private func listenForSilence() async {
    while (try? await parts.clock.sleep(seconds: Self.silenceEvery)) != nil, state != .gone {
      guard state == .running, let helper else { continue }
      quiet += Self.silenceEvery
      // It is called again then.
      if quiet > Self.silence { helper.close(.exit) }
    }
  }

  private func heard(_ line: Data) {
    guard state == .running, let word = GuestWord(line: line),
      abs(word.now - parts.clock.millis()) <= Self.clockMayBeOff
    else { return }
    quiet = 0
    progress.word = word
    if !progress.hasRightHelper, let kit = progress.kit, let helper {
      send(HostWord(kit: kit), to: helper)
    }
    // An older helper, or one that has not heard the last value yet, serves nothing there for us.
    desk?.trust(word.desk == value && progress.hasRightHelper ? value : nil)
    let shown = value.map(WorkValue.of)
    work?.trust(word.work == shown && progress.hasRightHelper ? shown : nil)
    openWay()
    tellSoon()
  }

  private func keepTime() async {
    while (try? await parts.clock.sleep(seconds: Self.clockEvery)) != nil, state != .gone {
      if state == .running { sayTime() }
    }
  }

  private func sayTime() {
    if let helper { send(HostWord(now: parts.clock.millis()), to: helper) }
  }

  private func sayValue() {
    guard let helper, state == .running else { return }
    let new = DeskValue.new()
    value = new
    desk?.trust(nil)
    work?.trust(nil)
    send(HostWord(desk: new, work: needsWork ? true : nil), to: helper)
  }

  private func send(_ word: HostWord, to helper: LineChannel) {
    guard let line = try? JSONEncoder().encode(word) else { return }
    helper.send(line)
  }

  /// What the guest says and does may change with every line.
  private func tellSoon() {
    guard !isHoldingBack, state == .running, progress.report != told else { return }
    tell()
    isHoldingBack = true
    Task {
      try? await parts.clock.sleep(seconds: Self.reportEvery)
      isHoldingBack = false
      tellSoon()
    }
  }

  private func tell() {
    let now = progress.report
    guard now != told else { return }
    told = now
    parts.report(now)
  }
}

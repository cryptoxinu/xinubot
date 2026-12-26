import Foundation
import HelperCore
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
}

/// What `xinu-vm` does with its one guest (L60, rules 7, 8, 11 and 12; R-586, points 4 to 6). Its own end is the end of the
/// guest, so whatever cannot be done in order is done by leaving.
@MainActor public final class GuestRun {
  /// So far may the guest's clock be off while its programs have a way out.
  static let clockMayBeOff = 5_000
  static let clockEvery: Double = 10 * 60
  static let callEvery: Double = 1
  static let callsAtEnd = 5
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

    public init(
      make:
        @escaping @MainActor (
          _ set: URL, _ kit: URL?, _ size: GuestSize,
          _ ended: @escaping @MainActor (Bool) -> Void
        ) throws -> any GuestMachine,
      clock: any HostClock, report: @escaping @MainActor (Report) -> Void,
      leave: @escaping @MainActor () -> Void
    ) {
      self.make = make
      self.clock = clock
      self.report = report
      self.leave = leave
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
  private var progress = GuestProgress(attempt: 0)
  private var told: Report?
  private var way = ""
  /// Of this start or wake, until the clock is right and the relay has it.
  private var credential: ProxyCredential?
  private var relay: Relay?
  private var helper: LineChannel?
  /// The read-only disk with the helper of this build is in the guest.
  private var hasKit = false
  /// The processors stand still, also when an order came in between.
  private var isStill = false
  /// One thing at a time is done with the machine.
  private var last: Task<Void, Never>?

  public init(_ parts: Parts) { self.parts = parts }

  public func take(_ order: Order) {
    if case .start(let attempt, let folder, let size, let way, let proxy, let kit) = order {
      guard state == .empty else { return }
      self.way = way
      credential = proxy
      progress = GuestProgress(attempt: attempt)
      hasKit = kit != nil
      let files = GuestFolder(root: URL(filePath: folder, directoryHint: .isDirectory))
      return start(files.live, kit.map { URL(filePath: $0) }, size)
    }
    switch order {
    case .rest(progress.attempt): rest()
    case .wake(progress.attempt, let proxy): wake(proxy)
    case .pause(progress.attempt): close(isPause: true)
    case .stop(progress.attempt): close(isPause: false)
    // Another attempt is nobody here.
    default: return
    }
  }

  /// Nobody is there any more who could give an order. It returns once the guest is off.
  public func alone() async {
    close(isPause: false)
    await last?.value
  }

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
    } catch {
      return end(.failed)
    }
    machine = made
    state = .starting
    tell()
    Task {
      do { try await made.start() } catch { return end(.failed) }
      guard state == .starting else { return }
      state = .running
      Task { await talk(with: made) }
      Task { await keepTime() }
    }
  }

  /// The way out is closed here and now. The rest follows as soon as the machine can.
  private func rest() {
    closeWay()
    then { [self] in
      guard state == .running, let machine else { return }
      do { try await machine.halt() } catch { return end(.failed) }
      isStill = true
      guard state == .running else { return }
      state = .resting
      progress.rested()
      tell()
    }
  }

  private func wake(_ proxy: ProxyCredential?) {
    then { [self] in
      guard state == .running || state == .resting, let machine else { return }
      if state == .resting {
        do { try await machine.goOn() } catch { return end(.failed) }
        isStill = false
        guard state == .resting else { return }
        state = .running
      }
      closeWay()
      credential = proxy
      progress.woke()
      tell()
      sayTime()
    }
  }

  /// `isPause`: it stands still first, and goes on only to shut down.
  private func close(isPause: Bool) {
    closeWay()
    guard state == .running || state == .resting else {
      // It cannot be asked for anything yet.
      if state == .starting || state == .empty { end(.off) }
      return
    }
    state = .closing
    then { [self] in
      guard state == .closing, let machine else { return }
      do {
        if isPause && !isStill {
          try await machine.halt()
          isStill = true
        }
        if isPause {
          progress.rested()
          tell()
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

  private func end(_ stage: Stage) {
    guard state != .gone else { return }
    state = .gone
    closeWay()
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
    credential = nil
  }

  /// Until the clock of the guest is right no program in it has a way out, as certificates are judged by it.
  private func openWay() {
    guard state == .running, let machine, let credential, relay == nil else { return }
    let made = Relay(way: way, credential: credential) { [weak self] in
      Task { @MainActor in self?.answered() }
    }
    relay = made
    made.attach(to: machine)
    if let helper { send(HostWord(way: true), to: helper) }
  }

  private func answered() {
    // One that was closed meanwhile says nothing about the way that is open now.
    guard let relay, relay.answered > 0 else { return }
    progress.hasRelayAnswered = true
    tell()
  }

  /// Keeps a connection to the guest's helper, which comes up with macOS inside.
  private func talk(with machine: any GuestMachine) async {
    while state != .gone {
      if state != .resting, let end = await machine.call(port: LinkPort.helper) {
        let channel = LineChannel(descriptor: end, longest: GuestWord.longest)
        helper = channel
        sayTime()
        for await line in channel.lines { heard(line) }
        helper = nil
      }
      guard (try? await parts.clock.sleep(seconds: Self.callEvery)) != nil else { return }
    }
  }

  private func heard(_ line: Data) {
    guard state == .running, let word = GuestWord(line: line),
      abs(word.now - parts.clock.millis()) <= Self.clockMayBeOff
    else { return }
    if hasKit, word.helper != HelperKit.version, let helper {
      send(HostWord(kit: HelperKit.version), to: helper)
    }
    progress.word = word
    openWay()
    tell()
  }

  private func keepTime() async {
    while (try? await parts.clock.sleep(seconds: Self.clockEvery)) != nil, state != .gone {
      if state == .running { sayTime() }
    }
  }

  private func sayTime() {
    if let helper { send(HostWord(now: parts.clock.millis()), to: helper) }
  }

  private func send(_ word: HostWord, to helper: LineChannel) {
    guard let line = try? JSONEncoder().encode(word) else { return }
    helper.send(line)
  }

  private func tell() {
    let now = progress.report
    guard now != told else { return }
    told = now
    parts.report(now)
  }
}

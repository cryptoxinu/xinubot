import Foundation
import HelperCore
import Synchronization
import XinuProtocol

/// The house in which this Mac stands, for the bot of another Mac (R-683). It starts `xinu-house` here when that bot asks
/// for it, and passes its lines on as they are. Its files, its keys and the record of its program are apart from those of
/// a bot that lives on this Mac.
public actor HelperHouse {
  /// What that bot hears without having asked.
  public enum Word: Sendable, Equatable {
    /// A line of the program that was started as this run.
    case line(run: Int, String)
    case ended(run: Int)
    /// This Mac stands in another network now.
    case network(NetworkSeen)
  }

  /// Bytes in one line of the program, as `NodeHouseLine` has it. One that says more loses its line, and is started anew.
  static let longest = 1024 * 1024

  /// The two ends of the way to the program that starts next. It has no name, so nobody else finds or joins it.
  private final class Passage: Sendable {
    private let ours = Mutex<LineChannel?>(nil)
    func open() throws -> Int32 {
      let pair = try ChannelPair()
      ours.withLock { $0 = LineChannel(descriptor: pair.ours, longest: HelperHouse.longest) }
      return pair.theirs
    }
    func take() -> LineChannel? {
      ours.withLock { one in
        defer { one = nil }
        return one
      }
    }
  }

  private final class Trust: Sendable {
    let key = Mutex<Data?>(nil)
    let approvals = Mutex(HouseApprovals(HelperState()))
  }
  private let trust: Trust
  private let keeper: HouseKeeper
  private let watch: NetworkWatch
  private let vault: any SecretVault
  private let data: URL
  private let passage: Passage
  private var tells: (@Sendable (Word) -> Void)?
  private var run: (number: Int, channel: LineChannel)?
  /// The start or the end that was asked for last. The next one waits for it.
  private var last: Task<Void, Never>?

  /// `data`: a folder that nothing else uses, and `vault` one of its own too: with the pairing both go. `run` is the folder
  /// of this app's records, by which Stop finds the program.
  public init(
    data: URL, vault: any SecretVault, plan: @escaping @Sendable () throws -> LaunchPlan?,
    isOurs: @escaping @Sendable () -> Bool, run: RunFolder, table: any ProcessTable,
    clock: any HostClock, network: any NetworkReading, log: @escaping @Sendable (Data) -> Void
  ) {
    self.init(
      data: data, vault: vault, network: network,
      .init(
        plan: plan, isOurs: isOurs, secrets: Secrets(vault: vault), run: run, table: table,
        clock: clock, network: { NetworkNow() }, approvals: { HouseApprovals(HelperState()) },
        log: log))
  }
  init(
    data: URL, vault: any SecretVault, network: any NetworkReading, _ parts: HouseKeeper.Parts
  ) {
    let trust = Trust()
    self.trust = trust
    let watch = NetworkWatch(
      network,
      key: {
        guard let key = trust.key.withLock({ $0 }) else {
          throw HelperFailure(.conflict, "Waiting for the host.")
        }
        return key
      }, clock: parts.clock)
    let passage = Passage()
    self.passage = passage
    var parts = parts
    parts.approvals = { trust.approvals.withLock { $0 } }
    parts.child = .helper
    parts.way = { try passage.open() }
    parts.network = { watch.now() }
    self.data = data
    self.vault = vault
    self.watch = watch
    keeper = HouseKeeper(parts)
  }

  /// The paired line checked both signatures and the challenge for this connection.
  public func receiveTrust(_ body: Data, host: String) async throws {
    struct Bundle: Decodable {
      let network: Data
      let approvals: HouseApprovals
    }
    try finishRemoval()
    let incoming = try JSONDecoder().decode(Bundle.self, from: body)
    let pin = Data(host.utf8)
    guard incoming.network.count == 32, !pin.isEmpty,
      (try vault.read("paired.host") ?? pin) == pin
    else { throw HelperFailure(.conflict, "Pair with this Mac again.") }
    try vault.write("paired.host", pin)
    try vault.write("paired.approvals", JSONEncoder().encode(incoming.approvals))
    trust.key.withLock { $0 = incoming.network }
    trust.approvals.withLock { $0 = incoming.approvals }
    await keeper.approvalsChanged()
  }

  /// The bot is there, and hears from now on what `tells` says.
  public func began(_ tells: @escaping @Sendable (Word) -> Void) async {
    self.tells = tells
    // The one that asks for a start is this app itself, for that bot.
    await keeper.serves(getpid())
    let keeper = keeper
    await watch.leaves { await keeper.leaves(by: $0) }
    await watch.begin { [weak self] in await self?.moved($0) ?? false }
    await watch.greeted()
  }
  private func moved(_ seen: NetworkSeen) -> Bool {
    guard let tells else { return false }
    tells(.network(seen))
    return true
  }

  public nonisolated func seen() -> NetworkSeen { watch.seen() }

  /// Throws when nothing was started. What ran before has ended then all the same.
  public func start(_ number: Int, in mark: String) async throws {
    try await inTurn { try await self.starts(number, in: mark) }
  }
  private func starts(_ number: Int, in mark: String) async throws {
    leave()
    try finishRemoval()
    guard trust.key.withLock({ $0 != nil }), tells != nil else {
      throw HelperFailure(.conflict, "the bot is not there any more")
    }
    // Nobody else makes it, and after a removal it is gone.
    try FileManager.default.createDirectory(
      at: data, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
    // The word is for a door, and here is none.
    try await keeper.starts("", in: mark)
    guard let channel = passage.take() else {
      throw HelperFailure(.toolFailed, "the house could not be started")
    }
    run = (number, channel)
    Task { await self.follow(number, channel) }
  }

  /// For the run that is there now. A word for an earlier one goes nowhere.
  public func say(_ number: Int, _ line: String) {
    guard let run, run.number == number else { return }
    run.channel.send(Data(line.utf8))
  }

  public func stop() async throws {
    try await inTurn {
      await self.leave()
      try await self.keeper.ends()
    }
  }

  /// The line to the bot has ended. Its program does not outlive that, and nothing starts until it is there again.
  public func ended() async {
    tells = nil
    leave()
    await keeper.stop()
    trust.key.withLock { $0 = nil }
    trust.approvals.withLock { $0 = HouseApprovals(HelperState()) }
  }

  /// The pairing is over: the keys of the things in this house and all that the program has written go.
  public func forget() async throws {
    await ended()
    try Data().write(to: removal, options: .atomic)
    try finishRemoval()
  }

  private var removal: URL { data.appendingPathExtension("removing") }

  private func finishRemoval() throws {
    guard FileManager.default.fileExists(atPath: removal.path) else { return }
    for one in try vault.list() { try vault.delete(one.name) }
    do { try FileManager.default.removeItem(at: data) } catch CocoaError.fileNoSuchFile {}
    try FileManager.default.removeItem(at: removal)
  }

  private func leave() {
    run?.channel.close(.exit)
    run = nil
  }

  private func follow(_ number: Int, _ channel: LineChannel) async {
    for await line in channel.lines {
      tells?(.line(run: number, String(decoding: line, as: UTF8.self)))
    }
    if run?.number == number { run = nil }
    tells?(.ended(run: number))
  }

  private func inTurn(_ work: @escaping @Sendable () async throws -> Void) async throws {
    let before = last
    let task = Task {
      await before?.value
      try await work()
    }
    last = Task { _ = await task.result }
    try await task.value
  }
}

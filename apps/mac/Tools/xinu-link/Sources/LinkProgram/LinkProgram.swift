import Foundation
import LinkCore
import Synchronization
import XinuProtocol
import XinuSigning

final class Counter: Sendable {
  private let state = Mutex(0)
  var value: Int { state.withLock { $0 } }
  func add(_ more: Int) { state.withLock { $0 += more } }
}

/// Follows the orders of Xinu Host: a place on each relay with the host's one key, and the list of who may call. It tells
/// our relay that list too. It keeps nothing and writes nothing but its reports.
public actor LinkProgram {
  /// Before a place that could not be taken is tried again.
  static let pause: Duration = .seconds(1)

  /// Before the free relays are asked again when none answered.
  static let pauseOfChoice: Duration = .seconds(3)

  /// How often a place is looked at. One whose relay is silent for `renewal` is taken anew, since the library waits longer
  /// and longer between its own attempts (rule 13). A free relay that is gone for `moving` is left for another (rule 20).
  static let look: Duration = .seconds(5)
  static let renewal: Duration = .seconds(20)
  static let moving: Duration = .seconds(600)

  /// The list goes to our relay again after so long, for it forgets everything when it is restarted.
  static let listed: Duration = .seconds(60)
  /// The month is reported again when so many bytes came together.
  static let news = 10_000_000

  private let carrier: any LinkCarrier
  private let freeRelays: [String]
  private let teller: any RelayTeller
  private let now: @Sendable () -> Date
  private let clock: any Clock<Duration>
  private let words: @Sendable () -> Int
  private let report: @Sendable (LinkReport) -> Void
  private var secret: Data?
  private var forwarder: Forwarder?
  private var places: [Place] = []
  private var choice: Task<Void, Never>?
  private var free: [LinkRelay] = []
  private var list: LinkAdmitParams?
  /// What our relay said last, and what of it Xinu Host knows.
  private var month: LinkMonth?
  private var told: LinkMonth?
  private var isRefused = false
  /// The key of a probe that is under way. Our relay lets nobody through whom it does not know.
  private var guest: LinkKey?
  private var lastAt = 0
  /// The newest list that goes to our relay, and whether it still waits for the one before it.
  private var sending: Task<Bool, Never>?
  private var isWaiting = false
  private var minutes: Task<Void, Never>?
  private var pulse: Task<Void, Never>?
  private var hasList = false
  private var isReady = false
  private var last = LinkReport()

  /// The host on one relay.
  private struct Place {
    let relay: LinkRelay
    let task: Task<Void, Never>
    let care: Task<Void, Never>
    let isOn: Told<Bool>

    func end() {
      task.cancel()
      care.cancel()
    }
  }

  public init(
    carrier: any LinkCarrier, freeRelays: [String] = [],
    teller: any RelayTeller = HttpsTeller(), clock: any Clock<Duration> = ContinuousClock(),
    now: @escaping @Sendable () -> Date = { Date() },
    words: @escaping @Sendable () -> Int = { 0 },
    report: @escaping @Sendable (LinkReport) -> Void
  ) {
    self.carrier = carrier
    self.freeRelays = freeRelays
    self.teller = teller
    self.now = now
    self.clock = clock
    self.words = words
    self.report = report
  }

  /// False for a line that is no order. Then nobody knows any more what holds, and the program ends.
  public func take(_ line: Data) -> Bool {
    guard let order = try? JSONDecoder().decode(LinkOrder.self, from: line) else { return false }
    if let start = order.start {
      guard secret == nil, let key = bytes(ofBase64url: start.key),
        LinkKeys.publicKey(of: key) != nil
      else { return false }
      secret = key
      let (gateway, pairing) = (start.gateway, start.pairing)
      forwarder = Forwarder(
        gateway: { try SocketStream.connect(unix: gateway) },
        pairing: { try SocketStream.connect(unix: pairing) }, clock: clock,
        changed: { [weak self] in Task { await self?.tell() } })
      pulse = Task { [clock, weak self] in
        while (try? await clock.sleep(for: .seconds(LinkReport.pace))) != nil {
          guard let self else { return }
          await self.beat()
        }
      }
      minutes = Task { [clock, weak self] in
        while (try? await clock.sleep(for: Self.listed)) != nil {
          guard let self else { return }
          await self.tellRelay()
        }
      }
    }
    guard let secret, let forwarder else { return false }
    if let list = order.allow {
      forwarder.allow(
        AllowList(
          devices: Set(list.devices), code: list.code,
          gone: Dictionary((list.gone ?? []).map { ($0.key, $0.word) }) { first, _ in first }))
      hasList = true
      if self.list?.own?.url != list.own?.url { (month, told, isRefused) = (nil, nil, false) }
      let isNews = self.list != list
      self.list = list
      if isNews { tellRelay() }
    }
    if let relays = order.relays { free = relays }
    move(secret, forwarder)
    if let probe = order.probe { ask(probe, secret) }
    if order.choose == true { choose() }
    tell()
    return true
  }

  /// From here and past the lock of the forwarder, so that it stops when either of them hangs.
  private func beat() {
    guard let forwarder, forwarder.counts.open >= 0 else { return }
    report(LinkReport(alive: true))
  }

  public func end() {
    pulse?.cancel()
    minutes?.cancel()
    choice?.cancel()
    for place in places { place.end() }
    places = []
    forwarder?.end()
  }

  /// The free ones, and ours for as long as its month is not used up: then it counts as one that is down (R-363). A place
  /// that stays is not touched, so nobody who came over it is cut off.
  private func move(_ secret: Data, _ forwarder: Forwarder) {
    let own = list?.own.flatMap { isSpent($0) ? nil : LinkRelay(kind: .own, url: $0.url) }
    let relays = free + (own.map { [$0] } ?? [])
    for place in places where !relays.contains(place.relay) { place.end() }
    places = relays.map { relay in
      places.first { $0.relay == relay } ?? stand(on: relay, secret, forwarder)
    }
  }

  private func stand(on relay: LinkRelay, _ secret: Data, _ forwarder: Forwarder) -> Place {
    let isOn = Told(false)
    let held = Held()
    let task = Task { [carrier, clock, weak self] in
      while !Task.isCancelled {
        if let endpoint = try? await limited(
          LinkLimits.dial, clock, late: { $0.close() },
          { try await carrier.endpoint(secret: secret, relay: relay, accepts: true) })
        {
          let watch = Task {
            for await now in endpoint.places() {
              isOn.set(now)
              await self?.placed(relay, now)
            }
          }
          let counted = Counted(endpoint)
          held.set(counted)
          await withTaskCancellationHandler {
            await forwarder.serve(counted)
          } onCancel: {
            endpoint.close()
          }
          held.set(nil)
          watch.cancel()
          endpoint.close()
          isOn.set(false)
          await self?.tell()
        }
        try? await clock.sleep(for: Self.pause)
      }
    }
    let care = Task { [clock, weak self] in
      var (silent, gone) = (Duration.zero, Duration.zero)
      while (try? await clock.sleep(for: Self.look)) != nil {
        if isOn.value {
          (silent, gone) = (.zero, .zero)
          continue
        }
        silent += Self.look
        gone += Self.look
        // Somebody may still be on it directly, and stays.
        if silent >= Self.renewal, held.close() { silent = .zero }
        if gone >= Self.moving, relay.kind == .free {
          gone = .zero
          await self?.choose()
        }
      }
    }
    return Place(relay: relay, task: task, care: care, isOn: isOn)
  }

  private func placed(_ relay: LinkRelay, _ isOn: Bool) {
    if isOn, relay.kind == .own { tellRelay() }
    // Back before another one was found.
    if isOn, relay.kind == .free, free.contains(relay) {
      choice?.cancel()
      choice = nil
    }
    tell()
  }

  // MARK: Our relay

  private func isSpent(_ own: LinkOwn) -> Bool { used(own).bytes >= own.limit }

  /// The larger figure counts: what the daemon kept, or what the relay said since. A new month begins at the relay.
  private func used(_ own: LinkOwn) -> RelayList.Used {
    guard let month, month.month >= own.month else {
      return RelayList.Used(month: own.month, bytes: own.bytes)
    }
    return RelayList.Used(
      month: month.month,
      bytes: month.month == own.month ? max(own.bytes, month.bytes) : month.bytes)
  }

  /// One list after the other, for the relay takes none that is older than its last. One that waits says what holds when
  /// its turn comes, so there is never more than one behind.
  @discardableResult
  private func tellRelay() -> Task<Bool, Never>? {
    guard list?.own != nil else { return nil }
    if isWaiting, let sending { return sending }
    let before = sending
    isWaiting = true
    let task = Task {
      _ = await before?.value
      return await self.sendList()
    }
    sending = task
    return task
  }

  /// Whether the relay took it.
  private func sendList() async -> Bool {
    isWaiting = false
    guard let secret, let list, let own = list.own else { return false }
    lastAt = max(Int(now().timeIntervalSince1970 * 1000), lastAt + 1)
    let keys = [guest, list.code].compactMap(\.self) + list.devices
    let message = RelayList(
      relay: own.url, at: lastAt, keys: Array(keys.prefix(RelayList.most)), used: used(own))
    guard let request = message.signed(by: secret) else { return false }
    let answer = await teller.tell(request)
    // Another relay was entered meanwhile.
    guard self.list?.own?.url == own.url else { return false }
    switch answer {
    case .taken(let month):
      isRefused = false
      take(month)
    case .refused: isRefused = true
    case nil: return false
    }
    tell()
    return answer != .refused
  }

  private func take(_ new: LinkMonth) {
    guard let secret, let forwarder, let own = list?.own else { return }
    month = new
    if new.month == own.month { month?.bytes = max(new.bytes, own.bytes) }
    move(secret, forwarder)
    guard let month else { return }
    let isNews =
      told?.month != month.month || told?.limit != month.limit
      || month.bytes - (told?.bytes ?? 0) >= Self.news
      || isSpent(own) && (told?.bytes ?? 0) < own.limit
    guard isNews else { return }
    told = month
    report(LinkReport(month: month))
  }

  /// Dials the own key over that relay with a key made for this one call. It is on no list, so being sent away is the
  /// good answer.
  private func ask(_ probe: LinkOrder.Probe, _ secret: Data) {
    guard let own = LinkKeys.publicKey(of: secret) else { return }
    let caller = LinkKeys.newSecret()
    Task { [carrier, clock, report] in
      guard await self.isKnown(caller, at: probe.relay) else {
        return report(LinkReport(probed: .init(n: probe.n, answers: false)))
      }
      let answers = try? await limited(LinkLimits.dial, clock) {
        let endpoint = try await carrier.endpoint(
          secret: caller, relay: probe.relay, accepts: false)
        defer { endpoint.close() }
        let connection = try await endpoint.dial(own)
        defer { connection.close(.done) }
        return connection.peer == own
      }
      self.forget(caller)
      report(LinkReport(probed: .init(n: probe.n, answers: answers ?? false)))
    }
  }

  /// The free relay lets everybody through. Ours has to hear of this caller first, for as long as it takes.
  private func isKnown(_ caller: Data, at relay: LinkRelay) async -> Bool {
    guard relay.kind == .own, list?.own?.url == relay.url else { return true }
    guest = LinkKeys.publicKey(of: caller)
    return await tellRelay()?.value ?? false
  }

  private func forget(_ caller: Data) {
    guard guest != nil, guest == LinkKeys.publicKey(of: caller) else { return }
    guest = nil
    tellRelay()
  }

  /// The first free relay on which a place can be had. The key is made for this alone, so none of them learns the host's.
  private func choose() {
    guard choice == nil, !freeRelays.isEmpty else { return }
    choice = Task { [carrier, clock, freeRelays, weak self] in
      while !Task.isCancelled {
        let first = Once<LinkRelay>()
        await withTaskGroup(of: Void.self) { group in
          for url in freeRelays {
            let relay = LinkRelay(kind: .free, url: url)
            group.addTask {
              if await Self.answers(relay, carrier, clock) { first.set(relay) }
            }
          }
          for await _ in group where first.value != nil { group.cancelAll() }
        }
        if let relay = first.value { return await self?.chose(relay) ?? () }
        try? await clock.sleep(for: Self.pauseOfChoice)
      }
    }
  }

  /// Xinu Host may ask once more, when it could not write the answer down.
  private func chose(_ relay: LinkRelay) {
    choice = nil
    report(LinkReport(chosen: relay))
  }

  private static func answers(
    _ relay: LinkRelay, _ carrier: any LinkCarrier, _ clock: any Clock<Duration>
  ) async -> Bool {
    let isOn = try? await limited(LinkLimits.dial, clock) {
      let endpoint = try await carrier.endpoint(
        secret: LinkKeys.newSecret(), relay: relay, accepts: false)
      defer { endpoint.close() }
      for await isOn in endpoint.places() where isOn { return true }
      return false
    }
    return isOn ?? false
  }

  /// Says what is new since the last report.
  private func tell() {
    guard let secret, let forwarder else { return }
    let counts = forwarder.counts
    func isOn(_ kind: LinkRelay.Kind) -> Bool? {
      let same = places.filter { $0.relay.kind == kind }
      return same.isEmpty ? nil : same.contains { $0.isOn.value }
    }
    var new = LinkReport()
    // Before the list nobody is let in, and without a place nobody comes.
    if !isReady, hasList, places.contains(where: { $0.isOn.value }) {
      isReady = true
      new.ready = LinkKeys.publicKey(of: secret).map { .init(id: $0) }
    }
    let state = LinkReport.State(
      own: isOn(.own), free: isOn(.free), open: counts.open, refused: isRefused ? true : nil)
    if state != last.state { new.state = state }
    let sums = LinkReport.Counts(
      joined: counts.joined, refused: counts.refused, words: words())
    if sums != last.counts { new.counts = sums }
    guard new != LinkReport() else { return }
    last = LinkReport(state: state, counts: sums)
    report(new)
  }
}

/// One endpoint, and how many are on it.
private final class Counted: LinkEndpoint {
  private struct Call: LinkCall {
    let base: any LinkCall
    let open: Counter
    var claimed: LinkKey? { base.claimed }
    func answer() async throws -> any LinkConnection {
      let connection = try await base.answer()
      open.add(1)
      Task { [open] in
        _ = await connection.ended()
        open.add(-1)
      }
      return connection
    }
    func drop() { base.drop() }
  }

  let open = Counter()
  private let base: any LinkEndpoint
  init(_ base: any LinkEndpoint) { self.base = base }

  var id: LinkKey { base.id }
  var isOnRelay: Bool { base.isOnRelay }
  func places() -> AsyncStream<Bool> { base.places() }
  func dial(_ key: LinkKey) async throws -> any LinkConnection { try await base.dial(key) }
  func next() async -> (any LinkCall)? { await base.next().map { Call(base: $0, open: open) } }
  func close() { base.close() }
}

/// The endpoint of a place, which changes when it is taken anew.
private final class Held: Sendable {
  private let endpoint = Mutex<Counted?>(nil)
  func set(_ new: Counted?) { endpoint.withLock { $0 = new } }
  /// False while somebody is on it, or when there is none.
  func close() -> Bool {
    guard let endpoint = endpoint.withLock({ $0 }), endpoint.open.value <= 0 else { return false }
    endpoint.close()
    return true
  }
}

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

/// A new Mac that answered, and the endpoint that was made for this one call.
private struct Reached: Sendable {
  let connection: any LinkConnection
  let endpoint: (any LinkEndpoint)?
  func close() {
    connection.close(.done)
    endpoint?.close()
  }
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
  /// A removed device has a day more to come to our relay once it was told, for the word may have been lost on its way.
  static let again: Double = 86_400
  /// The month is reported again when so many bytes came together.
  static let news = 10_000_000
  /// How often a relay that is no longer used is told so, a minute apart. One that is gone answers none.
  static let goodbyes = 10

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
  /// Left, while somebody is still on them directly.
  private var leaving: [Place] = []
  private var choice: Task<Void, Never>?
  private var free: [LinkRelay] = []
  private var list: LinkAdmitParams?
  /// What our relay said last, and what of it Xinu Host knows.
  private var month: LinkMonth?
  private var told: LinkMonth?
  private var isRefused = false
  private var isUntimely = false
  /// When each removed device was first told that it was.
  private var toldAt: [LinkKey: Date] = [:]
  /// The key of a probe that is under way. Our relay lets nobody through whom it does not know.
  private var guest: LinkKey?
  /// The time in the last list that the relay took. One that it refused says nothing: this clock may have been wrong.
  private var lastAt = 0
  /// A relay that is no longer used, and how often it still gets a list that lets nobody in.
  private var former: (relay: String, tries: Int)?
  /// The newest list that goes to our relay, and whether it still waits for the one before it.
  private var sending: Task<Bool, Never>?
  private var isWaiting = false
  private var minutes: Task<Void, Never>?
  private var pulse: Task<Void, Never>?
  private var dials: [Int: Task<Void, Never>] = [:]
  private var hasList = false
  private var isReady = false
  private var last = LinkReport()

  /// The host on one relay.
  private struct Place {
    let relay: LinkRelay
    let task: Task<Void, Never>
    let care: Task<Void, Never>
    let isOn: Told<Bool>
    let standing: Standing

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
          await self.leaveFormer()
        }
      }
    }
    guard let secret, let forwarder else { return false }
    if let list = order.allow {
      forwarder.allow(
        AllowList(
          devices: Set(list.devices), code: list.code, offered: Set(list.offered ?? []),
          gone: Dictionary((list.gone ?? []).map { ($0.key, $0.word) }) { first, _ in first }))
      hasList = true
      let before = self.list?.own?.url
      if before != list.own?.url {
        (month, told, isRefused, isUntimely) = (nil, nil, false, false)
        if former?.relay == list.own?.url { former = nil }
        if let before { former = (before, Self.goodbyes) }
      }
      let isNews = self.list != list
      self.list = list
      if before != list.own?.url { leaveFormer() }
      if isNews { tellRelay() }
    }
    if let relays = order.relays { free = relays }
    move(secret, forwarder)
    if let probe = order.probe { ask(probe, secret) }
    if let dial = order.dial { reach(dial, secret, forwarder) }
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
    for dial in dials.values { dial.cancel() }
    for place in places + leaving { place.end() }
    (places, leaving) = ([], [])
    forwarder?.end()
  }

  /// The free ones, and ours for as long as its month is not used up: then it counts as one that is down (R-363). A place
  /// that stays is not touched, so nobody who came over it is cut off. Nor is anybody who needs no relay any more: such a
  /// place takes nobody new, and ends with its last connection.
  private func move(_ secret: Data, _ forwarder: Forwarder) {
    let own = list?.own.flatMap { isSpent($0) ? nil : LinkRelay(kind: .own, url: $0.url) }
    let relays = free + (own.map { [$0] } ?? [])
    for place in places where !relays.contains(place.relay) { leave(place) }
    // A key has one place on each relay.
    for place in leaving where relays.contains(place.relay) { place.end() }
    leaving.removeAll { relays.contains($0.relay) }
    places = relays.map { relay in
      places.first { $0.relay == relay } ?? stand(on: relay, secret, forwarder)
    }
  }

  private func leave(_ place: Place) {
    guard place.standing.retire() else { return place.end() }
    place.care.cancel()
    leaving.append(place)
    Task { [clock] in
      var time = Duration.zero
      while place.standing.isDirect, time < Self.moving {
        guard (try? await clock.sleep(for: Self.look)) != nil else { break }
        time += Self.look
      }
      place.end()
      self.leaving.removeAll { $0.task == place.task }
    }
  }

  private func stand(on relay: LinkRelay, _ secret: Data, _ forwarder: Forwarder) -> Place {
    let (isOn, standing) = (Told(false), Standing())
    let task = Task { [carrier, clock, weak self] in
      while !Task.isCancelled, !standing.isLeft {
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
          standing.set(counted)
          await withTaskCancellationHandler {
            await forwarder.serve(counted)
          } onCancel: {
            endpoint.close()
          }
          standing.set(nil)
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
        if silent >= Self.renewal, standing.close() { silent = .zero }
        if gone >= Self.moving, relay.kind == .free {
          gone = .zero
          await self?.choose()
        }
      }
    }
    return Place(relay: relay, task: task, care: care, isOn: isOn, standing: standing)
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
    let at = max(milliseconds(now()), lastAt + 1)
    // A new Mac that waits to be dialled over our relay has to be let onto it as well.
    let keys = [guest, list.code].compactMap(\.self) + (list.offered ?? []) + list.devices
    let message = RelayList(
      relay: own.url, at: at, keys: Array(keys.prefix(RelayList.most)), removed: removed(list),
      used: used(own))
    guard let request = message.signed(by: secret) else { return false }
    let answer = await teller.tell(request)
    // Another relay was entered meanwhile.
    guard self.list?.own?.url == own.url else { return false }
    switch answer {
    case .taken(let month):
      (isRefused, isUntimely, lastAt) = (false, false, at)
      take(month)
    case .refused: (isRefused, isUntimely) = (true, false)
    case .untimely: (isRefused, isUntimely) = (true, true)
    case nil: return false
    }
    tell()
    return !isRefused
  }

  /// Those that still have to hear that they were removed, the last ones first. The daemon says until when at most.
  private func removed(_ list: LinkAdmitParams) -> [LinkKey]? {
    let (heard, time) = (forwarder?.told ?? [], now())
    toldAt = toldAt.filter { heard.contains($0.key) }
    for key in heard where toldAt[key] == nil { toldAt[key] = time }
    let gone = (list.gone ?? []).filter { one in
      guard let until = one.until, milliseconds(time) < until else { return false }
      return toldAt[one.key].map { time.timeIntervalSince($0) < Self.again } ?? true
    }
    return gone.isEmpty ? nil : gone.prefix(RelayList.mostRemoved).map(\.key)
  }

  /// Else a relay that goes on running would let everybody in who was on its last list, also who is removed later.
  private func leaveFormer() {
    guard let secret, let (relay, tries) = former else { return }
    former = tries > 1 ? (relay, tries - 1) : nil
    // Later than one that is still on its way there.
    let at = max(milliseconds(now()), lastAt + 1) + 1
    let last = RelayList(relay: relay, at: at, keys: [], used: nil)
    guard let request = last.signed(by: secret) else { return }
    Task {
      switch await self.teller.tell(request) {
      // Refused, it does not know this host any more either.
      case .taken, .refused: if self.former?.relay == relay { self.former = nil }
      case .untimely, nil: break
      }
    }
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
    report(LinkReport(month: month, monthOf: own.url))
  }

  // MARK: A new Mac

  /// Dials a new Mac once, on every way at the same time, and joins the first that answers to the pairing routes (R-519).
  /// It names its relays itself, so only those are used on which the host is or that the maker knows. With "Our relay
  /// only" none of the free ones is, although the host stands on one.
  private func reach(_ dial: LinkOrder.Dial, _ secret: Data, _ forwarder: Forwarder) {
    let key = dial.to.id
    guard forwarder.mayDial(key) else {
      return report(LinkReport(dialled: .init(n: dial.n, answers: false)))
    }
    let isFreeAllowed = list?.own?.only != true && places.contains { $0.relay.kind == .free }
    // Without a relay: on the network of this Mac.
    var ways: [(relay: LinkRelay?, standing: Standing?)] = [(nil, nil)]
    for relay in dial.to.relays.map(LinkRelay.init)
    where !ways.contains(where: { $0.relay == relay })
      && (relay.kind != .free || isFreeAllowed)
    {
      if let place = places.first(where: { $0.relay == relay }) {
        ways.append((relay, place.standing))
      } else if relay.kind == .free, freeRelays.contains(relay.url) {
        ways.append((relay, nil))
      }
    }
    dials[dial.n] = Task { [ways, carrier, clock, report, weak self] in
      let first = Once<Reached>()
      await withTaskGroup(of: Void.self) { group in
        for way in ways {
          group.addTask {
            let answered = try? await limited(
              LinkLimits.dial, clock, late: { $0.close() },
              { try await Self.dial(key, on: way.relay, way.standing, secret, carrier) })
            guard let answered else { return }
            if answered.connection.peer != key || !first.set(answered) { answered.close() }
          }
        }
        for await _ in group where first.value != nil { group.cancelAll() }
      }
      let reached = Task.isCancelled ? nil : first.value
      report(LinkReport(dialled: .init(n: dial.n, answers: reached != nil)))
      if let reached { await forwarder.serve(dialled: reached.connection) }
      first.value?.close()
      await self?.over(dial.n)
    }
  }
  private func over(_ dial: Int) { dials[dial] = nil }

  /// With the endpoint that stands on this relay, since a key has one place on each.
  private static func dial(
    _ key: LinkKey, on relay: LinkRelay?, _ standing: Standing?, _ secret: Data,
    _ carrier: any LinkCarrier
  ) async throws -> Reached {
    if let standing {
      guard let own = standing.endpoint else { throw LinkError.away }
      return Reached(connection: try await own.dial(key), endpoint: nil)
    }
    let endpoint = try await carrier.endpoint(secret: secret, relay: relay, accepts: false)
    do { return Reached(connection: try await endpoint.dial(key), endpoint: endpoint) } catch {
      endpoint.close()
      throw error
    }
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
      own: isOn(.own), free: isOn(.free), open: counts.open, refused: isRefused ? true : nil,
      clockOff: isUntimely ? true : nil)
    if state != last.state { new.state = state }
    let sums = LinkReport.Counts(
      joined: counts.joined, refused: counts.refused, words: words())
    if sums != last.counts { new.counts = sums }
    guard new != LinkReport() else { return }
    last = LinkReport(state: state, counts: sums)
    report(new)
  }
}

private func milliseconds(_ date: Date) -> Int { Int(date.timeIntervalSince1970 * 1000) }

/// One endpoint, and who is on it.
private final class Counted: LinkEndpoint {
  private struct Call: LinkCall {
    let base: any LinkCall
    let open: Guests
    var claimed: LinkKey? { base.claimed }
    func answer() async throws -> any LinkConnection {
      let connection = try await base.answer()
      Counted.count(connection, in: open)
      return connection
    }
    func drop() { base.drop() }
  }

  let open = Guests()
  private let isRetired = Mutex(false)
  private let base: any LinkEndpoint
  init(_ base: any LinkEndpoint) { self.base = base }

  private static func count(_ connection: any LinkConnection, in open: Guests) {
    let id = open.add(connection)
    Task {
      _ = await connection.ended()
      open.remove(id)
    }
  }

  /// Nobody new is let in from now on, and whom the relay carries finds another way.
  func retire() {
    isRetired.withLock { $0 = true }
    open.leaveRelay()
  }

  var id: LinkKey { base.id }
  var isOnRelay: Bool { base.isOnRelay }
  func places() -> AsyncStream<Bool> { base.places() }
  func dial(_ key: LinkKey) async throws -> any LinkConnection {
    let connection = try await base.dial(key)
    Self.count(connection, in: open)
    return connection
  }
  func next() async -> (any LinkCall)? {
    while let call = await base.next() {
      if !isRetired.withLock({ $0 }) { return Call(base: call, open: open) }
      call.drop()
    }
    return nil
  }
  func close() { base.close() }
}

/// The connections of one endpoint that have not ended.
private final class Guests: Sendable {
  private let state = Mutex<[UUID: any LinkConnection]>([:])
  var count: Int { state.withLock { $0.count } }
  var isDirect: Bool { state.withLock { $0.values.contains(where: \.isDirect) } }
  func leaveRelay() {
    for one in state.withLock({ Array($0.values) }) where !one.isDirect { one.close(.done) }
  }
  func add(_ connection: any LinkConnection) -> UUID {
    let id = UUID()
    state.withLock { $0[id] = connection }
    return id
  }
  func remove(_ id: UUID) { state.withLock { $0[id] = nil } }
}

/// The endpoint with which the host stands on a relay, while it has one. It changes when the place is taken anew.
private final class Standing: Sendable {
  private let state = Mutex<Counted?>(nil)
  private let left = Mutex(false)
  /// No place is taken there again.
  var isLeft: Bool { left.withLock { $0 } }
  var endpoint: Counted? { state.withLock { $0 } }
  func set(_ new: Counted?) { state.withLock { $0 = new } }
  /// Somebody is on it without the relay.
  var isDirect: Bool { endpoint?.open.isDirect == true }
  /// Only who needs no relay stays. False when that is nobody.
  func retire() -> Bool {
    left.withLock { $0 = true }
    guard let endpoint, endpoint.open.isDirect else { return false }
    endpoint.retire()
    return true
  }
  /// False while somebody is on it, or when there is none.
  func close() -> Bool {
    guard let endpoint, endpoint.open.count == 0 else { return false }
    endpoint.close()
    return true
  }
}

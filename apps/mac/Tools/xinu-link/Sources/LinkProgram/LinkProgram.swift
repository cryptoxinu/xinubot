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

/// Follows the orders of Xinu Host: a place on each relay with the host's one key, and the list of who may call. It keeps
/// nothing and writes nothing but its reports.
public actor LinkProgram {
  /// Before a place that could not be taken is tried again.
  static let pause: Duration = .seconds(1)

  /// Before the free relays are asked again when none answered.
  static let pauseOfChoice: Duration = .seconds(3)

  private let carrier: any LinkCarrier
  private let freeRelays: [String]
  private let clock: any Clock<Duration>
  private let words: @Sendable () -> Int
  private let report: @Sendable (LinkReport) -> Void
  private var secret: Data?
  private var forwarder: Forwarder?
  private var places: [Place] = []
  private var choice: Task<Void, Never>?
  private var pulse: Task<Void, Never>?
  private var hasList = false
  private var isReady = false
  private var last = LinkReport()

  /// The host on one relay.
  private struct Place {
    let relay: LinkRelay
    let task: Task<Void, Never>
    let isOn: Told<Bool>
  }

  public init(
    carrier: any LinkCarrier, freeRelays: [String] = [],
    clock: any Clock<Duration> = ContinuousClock(),
    words: @escaping @Sendable () -> Int = { 0 },
    report: @escaping @Sendable (LinkReport) -> Void
  ) {
    self.carrier = carrier
    self.freeRelays = freeRelays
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
    }
    guard let secret, let forwarder else { return false }
    if let list = order.allow {
      forwarder.allow(
        AllowList(
          devices: Set(list.devices), code: list.code,
          gone: Dictionary((list.gone ?? []).map { ($0.key, $0.word) }) { first, _ in first }))
      hasList = true
    }
    if let relays = order.relays { move(to: relays, secret, forwarder) }
    if let probe = order.probe { ask(probe, secret) }
    if order.choose == true, choice == nil { choose() }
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
    choice?.cancel()
    for place in places { place.task.cancel() }
    places = []
    forwarder?.end()
  }

  /// A place that stays is not touched, so nobody who came over it is cut off.
  private func move(to relays: [LinkRelay], _ secret: Data, _ forwarder: Forwarder) {
    for place in places where !relays.contains(place.relay) { place.task.cancel() }
    places = relays.map { relay in
      places.first { $0.relay == relay } ?? stand(on: relay, secret, forwarder)
    }
  }

  private func stand(on relay: LinkRelay, _ secret: Data, _ forwarder: Forwarder) -> Place {
    let isOn = Told(false)
    let task = Task { [carrier, clock, weak self] in
      while !Task.isCancelled {
        if let endpoint = try? await limited(
          LinkLimits.dial, clock, late: { $0.close() },
          { try await carrier.endpoint(secret: secret, relay: relay, accepts: true) })
        {
          let watch = Task {
            for await now in endpoint.places() {
              isOn.set(now)
              await self?.tell()
            }
          }
          await withTaskCancellationHandler {
            await forwarder.serve(endpoint)
          } onCancel: {
            endpoint.close()
          }
          watch.cancel()
          endpoint.close()
          isOn.set(false)
          await self?.tell()
        }
        try? await clock.sleep(for: Self.pause)
      }
    }
    return Place(relay: relay, task: task, isOn: isOn)
  }

  /// Dials the own key over that relay with a key made for this one call. It is on no list, so being sent away is the
  /// good answer.
  private func ask(_ probe: LinkOrder.Probe, _ secret: Data) {
    guard let own = LinkKeys.publicKey(of: secret) else { return }
    Task { [carrier, clock, report] in
      let answers = try? await limited(LinkLimits.dial, clock) {
        let endpoint = try await carrier.endpoint(
          secret: LinkKeys.newSecret(), relay: probe.relay, accepts: false)
        defer { endpoint.close() }
        let connection = try await endpoint.dial(own)
        defer { connection.close(.done) }
        return connection.peer == own
      }
      report(LinkReport(probed: .init(n: probe.n, answers: answers ?? false)))
    }
  }

  /// The first free relay on which a place can be had. The key is made for this alone, so none of them learns the host's.
  private func choose() {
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
    let state = LinkReport.State(own: isOn(.own), free: isOn(.free), open: counts.open)
    if state != last.state { new.state = state }
    let sums = LinkReport.Counts(
      joined: counts.joined, refused: counts.refused, words: words())
    if sums != last.counts { new.counts = sums }
    guard new != LinkReport() else { return }
    last = LinkReport(state: state, counts: sums)
    report(new)
  }
}

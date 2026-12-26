import Foundation
import Synchronization
import XinuProtocol

/// Who may call: the whole list, as the daemon gave it.
public struct AllowList: Sendable, Equatable {
  public var devices: Set<LinkKey>
  /// The key of the pairing code that is open now. It reaches the pairing routes only.
  public var code: LinkKey?
  /// New Macs that this side may dial. They reach the pairing routes only, and a call from one of them is a stranger's.
  public var offered: Set<LinkKey>
  /// The daemon's word for each device that was revoked.
  public var gone: [LinkKey: String]

  public init(
    devices: Set<LinkKey> = [], code: LinkKey? = nil, offered: Set<LinkKey> = [],
    gone: [LinkKey: String] = [:]
  ) {
    self.devices = devices
    self.code = code
    self.offered = offered
    self.gone = gone
  }

  enum Door { case gateway, pairing }

  /// `isDialled`: the connection was made from here.
  func door(of key: LinkKey, isDialled: Bool = false) -> Door? {
    if isDialled { return offered.contains(key) ? .pairing : nil }
    return devices.contains(key) ? .gateway : key == code ? .pairing : nil
  }
}

/// What may be told of the link: counts and nothing else.
public struct LinkCounts: Codable, Sendable, Equatable {
  /// Connections that are open now.
  public var open = 0
  /// Streams since the start that were joined to the daemon.
  public var joined = 0
  /// Calls since the start that were closed because the key was not on the list.
  public var refused = 0

  public init() {}
}

/// The host's side of the link. It lets listed keys in and joins each of their streams to one new connection of the
/// daemon. It reads no request (SEC-352).
public final class Forwarder: Sendable {
  /// Opens one new connection to the daemon.
  public typealias Way = @Sendable () async throws -> any ByteStream

  private struct Guest {
    let key: LinkKey
    let isDialled: Bool
    let connection: any LinkConnection
  }
  private struct State {
    /// Nil until the daemon has given it. Until then nobody is let in and nobody is sent away.
    var list: AllowList?
    var guests: [UUID: Guest] = [:]
    var counts = LinkCounts()
    /// Revoked devices that were connected and got the daemon's word on it.
    var told: Set<LinkKey> = []
  }

  private let gateway: Way
  private let pairing: Way
  private let clock: any Clock<Duration>
  private let state = Mutex(State())
  private let hasList = Once<Bool>()
  private let gate: Gate
  private let changed: @Sendable () -> Void

  /// `changed` is called when the counts are others than before.
  public init(
    gateway: @escaping Way, pairing: @escaping Way,
    clock: any Clock<Duration> = ContinuousClock(),
    changed: @escaping @Sendable () -> Void = {}
  ) {
    self.gateway = gateway
    self.pairing = pairing
    self.clock = clock
    self.changed = changed
    gate = Gate(
      atOnce: LinkLimits.strangersAtOnce, perSecond: LinkLimits.strangersPerSecond, clock: clock)
  }

  public var counts: LinkCounts { state.withLock { $0.counts } }
  /// The revoked devices to whom it was said, since the start.
  public var told: Set<LinkKey> { state.withLock { $0.told } }

  /// Takes the whole list. Whoever is no longer on it opens no stream from now on, and is gone within a second.
  public func allow(_ list: AllowList) {
    let gone = state.withLock { state in
      state.list = list
      state.told.formIntersection(list.gone.keys)
      return state.guests.values.filter { list.door(of: $0.key, isDialled: $0.isDialled) == nil }
    }
    hasList.set(true)
    guard !gone.isEmpty else { return }
    let clock = clock
    Task {
      try? await clock.sleep(for: LinkLimits.lastWord)
      for guest in gone {
        // The time of a new Mac is over, which is no word on its key.
        let word = guest.isDialled ? nil : list.gone[guest.key]
        guest.connection.close(guest.isDialled ? .done : .notListed(word: word))
        if word != nil { state.withLock { _ = $0.told.insert(guest.key) } }
      }
    }
  }

  /// Answers the calls of this endpoint until it is closed.
  public func serve(_ endpoint: any LinkEndpoint) async {
    await withDiscardingTaskGroup { group in
      while let call = await endpoint.next() {
        group.addTask { await self.take(call) }
      }
      group.cancelAll()
    }
  }

  public func mayDial(_ key: LinkKey) -> Bool {
    state.withLock { $0.list?.door(of: key, isDialled: true) != nil }
  }

  /// Serves a new Mac that this side has dialled, until its offer is over or it hangs up.
  public func serve(dialled connection: any LinkConnection) async {
    await withTaskCancellationHandler {
      await admit(connection, isDialled: true)
    } onCancel: {
      connection.close(.done)
    }
  }

  /// Ends every connection.
  public func end() {
    let guests = state.withLock { state in
      defer { state.list = AllowList() }
      return Array(state.guests.values)
    }
    for guest in guests { guest.connection.close(.done) }
  }

  private func take(_ call: any LinkCall) async {
    // A listed caller does not wait behind strangers. The claim decides only that; the handshake proves the key.
    let isKnown = state.withLock { state in
      call.claimed.map { state.list?.door(of: $0) != nil } ?? false
    }
    let answered: (any LinkConnection)?
    do {
      answered = try await isKnown ? answer(call) : gate.pass({ await self.answer(call) })
    } catch { return call.drop() }
    guard let connection = answered else { return }
    await withTaskCancellationHandler {
      await admit(connection)
    } onCancel: {
      connection.close(.done)
    }
  }

  private func answer(_ call: any LinkCall) async -> (any LinkConnection)? {
    do {
      return try await limited(
        LinkLimits.dial, clock, late: { $0.close(.lost) },
        {
          // During a start the list may take a moment.
          _ = await self.hasList.wait()
          return try await call.answer()
        })
    } catch {
      call.drop()
      return nil
    }
  }

  private func admit(_ connection: any LinkConnection, isDialled: Bool = false) async {
    let id = UUID()
    let key = connection.peer
    let refusal: LinkClose? = state.withLock { state in
      guard let list = state.list, list.door(of: key, isDialled: isDialled) != nil else {
        if isDialled { return .done }
        state.counts.refused += 1
        guard let word = state.list?.gone[key] else { return .notListed(word: nil) }
        state.told.insert(key)
        return .notListed(word: word)
      }
      guard state.guests.values.count(where: { $0.key == key }) < LinkLimits.connections else {
        return .lost
      }
      state.guests[id] = Guest(key: key, isDialled: isDialled, connection: connection)
      state.counts.open = state.guests.count
      return nil
    }
    changed()
    if let refusal { return connection.close(refusal) }
    await streams(of: connection, isDialled)
    connection.close(.done)
    state.withLock { state in
      state.guests[id] = nil
      state.counts.open = state.guests.count
    }
    changed()
  }

  private func streams(of connection: any LinkConnection, _ isDialled: Bool) async {
    let slots = Slots(LinkLimits.streams)
    await withDiscardingTaskGroup { group in
      while true {
        guard (try? await slots.take()) != nil, let stream = await connection.next() else { break }
        group.addTask {
          await self.join(stream, connection.peer, isDialled)
          slots.give()
        }
      }
      group.cancelAll()
    }
  }

  private func join(_ stream: any ByteStream, _ key: LinkKey, _ isDialled: Bool) async {
    // Asked again for each stream: the list may have changed since the connection was made.
    let way: Way? = state.withLock { state in
      switch state.list?.door(of: key, isDialled: isDialled) {
      case .gateway: gateway
      case .pairing: pairing
      case nil: nil
      }
    }
    guard let way else { return stream.abort(.cut) }
    guard let daemon = try? await limited(LinkLimits.dial, clock, late: { $0.abort(.cut) }, way)
    else { return stream.abort(.noDaemon) }
    state.withLock { $0.counts.joined += 1 }
    changed()
    await joined(stream, daemon)
  }
}

/// Passes bytes both ways, and the end of each way by itself, until both have ended. One piece is held in each direction.
func joined(_ a: any ByteStream, _ b: any ByteStream) async {
  await withTaskCancellationHandler {
    await withTaskGroup(of: PumpEnd.self) { group in
      group.addTask { await pump(a, b) }
      group.addTask { await pump(b, a) }
      for await end in group where end == .cut {
        a.abort(.cut)
        b.abort(.cut)
      }
    }
    a.abort(.done)
    b.abort(.done)
  } onCancel: {
    a.abort(.cut)
    b.abort(.cut)
  }
}

private enum PumpEnd {
  case whole
  /// The reader has closed. A server may do that once it has answered, before it was sent everything, and what it
  /// answered still has to arrive.
  case notWanted
  case cut
}

private func pump(_ from: any ByteStream, _ to: any ByteStream) async -> PumpEnd {
  while true {
    guard let piece = try? await from.read() else { return .cut }
    do {
      if piece.isEmpty {
        try await to.finish()
        return .whole
      }
      try await to.write(piece)
    } catch { return .notWanted }
  }
}

/// So many at once. Others wait in the order in which they came.
public final class Slots: Sendable {
  private struct Waiting {
    let id: UUID
    let one: CheckedContinuation<Void, any Error>
  }
  private let state: Mutex<(free: Int, waiting: [Waiting])>

  public init(_ count: Int) { state = Mutex((count, [])) }

  public var inLine: Int { state.withLock { $0.waiting.count } }

  /// Throws when the caller is cancelled while it waits. It holds nothing then and gives nothing back.
  public func take() async throws {
    let id = UUID()
    try await withTaskCancellationHandler {
      try await withCheckedThrowingContinuation { (one: CheckedContinuation<Void, any Error>) in
        let result: Result<Void, any Error>? = state.withLock { state in
          if state.free > 0 {
            state.free -= 1
            return .success(())
          }
          // A caller that ended before this moment is seen here, and one that ends after it is found in the list.
          if Task.isCancelled { return .failure(CancellationError()) }
          state.waiting.append(Waiting(id: id, one: one))
          return nil
        }
        if let result { one.resume(with: result) }
      }
    } onCancel: {
      let left = state.withLock { state -> Waiting? in
        guard let place = state.waiting.firstIndex(where: { $0.id == id }) else { return nil }
        return state.waiting.remove(at: place)
      }
      left?.one.resume(throwing: CancellationError())
    }
  }

  public func give() {
    let next = state.withLock { state in
      guard !state.waiting.isEmpty else {
        state.free += 1
        return nil as Waiting?
      }
      return state.waiting.removeFirst()
    }
    next?.one.resume()
  }
}

/// For callers who may be strangers: so many at once, and so many in a second.
final class Gate: Sendable {
  private let slots: Slots
  private let pause: Duration
  private let clock: any Clock<Duration>

  init(atOnce: Int, perSecond: Int, clock: any Clock<Duration>) {
    slots = Slots(atOnce)
    // Each slot is held for its share of a second at least, so all together never pass more than `perSecond`.
    pause = .seconds(1) * atOnce / perSecond
    self.clock = clock
  }

  /// Throws when the caller is cancelled before its turn.
  func pass<T: Sendable>(_ work: @Sendable () async -> T) async throws -> T {
    try await slots.take()
    let (clock, pause, slots) = (clock, pause, slots)
    let share = Task { try? await clock.sleep(for: pause) }
    let result = await work()
    Task {
      await share.value
      slots.give()
    }
    return result
  }
}

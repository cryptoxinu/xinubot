import Foundation
import IrohLib

public enum Choice: String, Sendable { case auto, own, free }
public enum Kind: String, Sendable { case own, free }

/// Two ways to one host, one for each relay. A way is taken only after the daemon has answered over it.
public actor DualWay: Way {
  public struct Relay: Sendable { let url: String; public init(url: String) { self.url = url } }
  let key: Data, host: String, relays: [Kind: Relay]
  let confirm: @Sendable (any Way) async throws -> Void
  let say: @Sendable (String) -> Void
  var ways: [Kind: IrohWay] = [:]
  public private(set) var current: Kind?
  public private(set) var choice: Choice
  var seen: (bytes: Int64, at: Date) = (0, Date())
  var backoff = Date.distantPast
  var busy: Task<IrohWay, any Error>?
  let headStart: Double, retryOwn: TimeInterval, direct: [String]
  var lost = false, asking = false

  public init(key: Data, host: String, relays: [Kind: Relay], choice: Choice, headStart: Double = 2.5, retryOwn: TimeInterval = 30, direct: [String] = [],
    say: @escaping @Sendable (String) -> Void, confirm: @escaping @Sendable (any Way) async throws -> Void) {
    self.key = key; self.host = host; self.relays = relays; self.choice = choice; self.headStart = headStart; self.retryOwn = retryOwn; self.direct = direct
    self.say = say; self.confirm = confirm
  }
  func allowed() -> [Kind] { switch choice { case .auto: [.own, .free]; case .own: [.own]; case .free: [.free] } }
  func way(_ k: Kind) async throws -> IrohWay {
    if let w = ways[k] { return w }
    let ep = try await bindEndpoint(key: key, relays: .own([relays[k]!.url], token: nil), lookUp: false, serve: false)
    if let w = ways[k] { try? await ep.close(); return w }
    let w = try IrohWay(endpoint: ep, host: host, relay: relays[k]!.url, direct: direct)
    ways[k] = w
    return w
  }
  func tryOne(_ k: Kind) async throws -> Kind {
    // A fresh endpoint dials at once; the old one is waiting out the library's growing pause between attempts.
    if isDown(k), let old = ways.removeValue(forKey: k) { Task { try? await old.endpoint.close() } }
    let w = try await way(k)
    let confirm = confirm
    do { try await within(5) { try await confirm(w) }
    } catch { await w.drop(); throw error }
    return k
  }
  func establish() async throws -> IrohWay {
    let order = allowed(), headStart = lost ? 0 : headStart, began = Date()
    var runs: [@Sendable () async throws -> Kind] = [{ try await self.tryOne(order[0]) }]
    if order.count > 1 {
      runs.append {
        // The second one starts after the head start, or at once when the first relay is known to be down.
        while Date().timeIntervalSince(began) < headStart {
          if await self.isDown(order[0]) { break }
          try await Task.sleep(for: .milliseconds(100))
        }
        return try await self.tryOne(order[1])
      }
    }
    let won = try await firstOf(runs)
    take(won)
    return ways[won]!
  }
  func isDown(_ k: Kind) -> Bool {
    guard let s = ways[k]?.endpoint.homeRelayStatus().first else { return false }
    return !s.isConnected && s.lastError != nil
  }
  func take(_ k: Kind) {
    if current != k { say("way \(k.rawValue)") }
    current = k; seen = (0, Date()); backoff = Date(); lost = false
  }
  public func open() async throws -> any ByteStream {
    if let current, let w = ways[current], let c = await w.connection, c.closeReason() == nil { return try await w.open() }
    if busy == nil { busy = Task { defer { busy = nil }; return try await establish() } }
    return try await busy!.value.open()
  }
  /// A request has had no answer for a while. Asks over both ways at once, and changes only when the present one stays
  /// silent and the other answers. Bytes received say nothing here: probes for a direct way arrive while a relay is dead.
  public func doubt() async {
    guard choice == .auto, let k = current, let w = ways[k], !asking else { return }
    asking = true
    defer { asking = false }
    let other: Kind = k == .own ? .free : .own, confirm = confirm
    let here = Task { (try? await within(3) { try await confirm(w); return true }) ?? false }
    let there = Task { (try? await self.tryOne(other)) != nil }
    if await here.value { return }
    guard await there.value, current == k else { return }
    say("doubt: \(k.rawValue) is silent")
    take(other)
    await w.drop()
  }
  /// The owner's flip. False when the new way did not answer; then nothing has changed.
  public func set(_ c: Choice) async -> Bool {
    let old = choice
    choice = c
    if let current, allowed().first == current { return true }
    guard let k = try? await tryOne(allowed()[0]) else {
      if c == .auto { return true }
      choice = old
      return false
    }
    let before = current
    take(k)
    if let before, before != k { await ways[before]?.drop() }
    return true
  }
  /// Every half second: a way that went quiet is given up, and "Automatic" goes back to our relay when it answers again.
  public func watch() async {
    while !Task.isCancelled {
      try? await Task.sleep(for: .milliseconds(500))
      guard let k = current, let w = ways[k], let c = await w.connection else { continue }
      let rx = c.stats().udpRxBytes
      if rx != seen.bytes { seen = (rx, Date()) }
      let relayed = c.paths().first { $0.isSelected }?.isRelay ?? true
      let quiet = Date().timeIntervalSince(seen.at)
      if c.closeReason() != nil || quiet > 8 || (relayed && isDown(k) && quiet > 1) {
        say("lost \(k.rawValue) after \(Int(quiet * 1000)) ms")
        current = nil; lost = true
        await w.drop()
      } else if choice == .auto, k == .free, Date().timeIntervalSince(backoff) > retryOwn {
        backoff = Date()
        Task { if (try? await tryOne(.own)) != nil, choice == .auto, current == .free { take(.own); await w.drop() } }
      }
    }
  }
  public func connection() async -> Connection? { guard let current else { return nil }; return await ways[current]?.connection }
  public func close() async { for w in ways.values { try? await w.endpoint.close() } }
}

/// Tells our relay which keys it may admit. The relay keeps the list in memory, so it is sent again after each restart.
public func pushKeys(_ keys: [String], relay: String, secret: SecretKey) async -> Bool {
  let list: [String: Any] = ["v": 1, "kind": "relay_keys", "relay": relay, "at": Int(Date().timeIntervalSince1970 * 1000), "keys": keys]
  let body = try! JSONSerialization.data(withJSONObject: list)
  var r = URLRequest(url: URL(string: relay + "keys")!, timeoutInterval: 10)
  r.httpMethod = "POST"; r.httpBody = body
  r.setValue(secret.public().description, forHTTPHeaderField: "x-xinu-host")
  r.setValue(secret.sign(message: Data("XINU1RELAYKEYS\n".utf8) + body).toBytes().base64EncodedString(), forHTTPHeaderField: "x-xinu-signature")
  return ((try? await URLSession.shared.data(for: r))?.1 as? HTTPURLResponse)?.statusCode == 204
}

/// The first that succeeds. Never waits for the others: the library's calls do not end when a Swift task is cancelled,
/// and a task group would wait for them.
public func firstOf<T: Sendable>(_ runs: [@Sendable () async throws -> T]) async throws -> T {
  let box = Once<T>(left: runs.count)
  let tasks = runs.map { run in Task { do { box.give(.success(try await run())) } catch { box.give(.failure(error)) } } }
  defer { tasks.forEach { $0.cancel() } }
  return try await withCheckedThrowingContinuation { box.wait($0) }
}
public func within<T: Sendable>(_ seconds: Double, _ run: @escaping @Sendable () async throws -> T) async throws -> T {
  let box = Once<T>(left: 1)
  let a = Task { do { box.give(.success(try await run())) } catch { box.give(.failure(error)) } }
  let b = Task { try await Task.sleep(for: .seconds(seconds)); box.give(.failure(Failure("no answer in \(seconds) s"))) }
  defer { a.cancel(); b.cancel() }
  return try await withCheckedThrowingContinuation { box.wait($0) }
}
final class Once<T: Sendable>: @unchecked Sendable {
  let lock = NSLock()
  var left: Int, result: Result<T, any Error>?, waiter: CheckedContinuation<T, any Error>?
  init(left: Int) { self.left = left }
  func give(_ r: Result<T, any Error>) {
    lock.lock()
    if case .failure = r { left -= 1; if left > 0 { lock.unlock(); return } }
    guard result == nil else { lock.unlock(); return }
    result = r
    let w = waiter; waiter = nil
    lock.unlock()
    w?.resume(with: r)
  }
  func wait(_ c: CheckedContinuation<T, any Error>) {
    lock.lock()
    if let result { lock.unlock(); c.resume(with: result) } else { waiter = c; lock.unlock() }
  }
}

import Foundation
import IrohLib

public let linkALPN = Data("xinu/1".utf8)

public enum Relays: Sendable {
  case own([String], token: String?)
  case publicOnes
  case none
}

public func bindEndpoint(key: Data?, relays: Relays, lookUp: Bool, serve: Bool) async throws -> Endpoint {
  let mode: RelayMode
  switch relays {
  case .own(let urls, let token):
    var map = try RelayMap.fromUrls(urls: urls)
    if let token { map = map.withAuthToken(authToken: token) }
    mode = RelayMode.custom(map: map)
  case .publicOnes: mode = RelayMode.defaultMode()
  case .none: mode = RelayMode.disabled()
  }
  return try await Endpoint.bind(
    options: EndpointOptions(
      preset: lookUp ? presetN0() : presetMinimal(), secretKey: key,
      alpns: serve ? [linkALPN] : nil, relayMode: mode))
}

public final class IrohStream: ByteStream, @unchecked Sendable {
  let s: SendStream
  let r: RecvStream
  init(_ b: BiStream) { s = b.send(); r = b.recv() }
  public func read() async throws -> Data { try await r.read(sizeLimit: 64 * 1024) }
  public func write(_ data: Data) async throws { try await s.writeAll(buf: data) }
  public func finish() async throws { try await s.finish() }
  public func abort() { Task { [s, r] in try? await s.reset(errorCode: 0); try? await r.stop(errorCode: 0) } }
}

/// Dials by key and keeps one connection; opens a new one when that has ended.
public actor IrohWay: Way {
  public let endpoint: Endpoint
  let addr: EndpointAddr
  public private(set) var connection: Connection?
  public init(endpoint: Endpoint, host: String, relay: String?, direct: [String]) throws {
    self.endpoint = endpoint
    addr = EndpointAddr(id: try EndpointId.fromString(s: host), relayUrl: relay, addresses: direct)
  }
  public func connect() async throws -> Connection {
    if let connection, connection.closeReason() == nil { return connection }
    let c = try await endpoint.connect(addr: addr, alpn: linkALPN)
    connection = c
    return c
  }
  public func drop() { try? connection?.close(errorCode: 0, reason: Data()); connection = nil }
  public func open() async throws -> any ByteStream { IrohStream(try await connect().openBi()) }
}

/// The host's side: admits listed keys only and joins each stream to one connection to the daemon.
public final class Forwarder: @unchecked Sendable {
  let endpoint: Endpoint
  let daemon: any Way
  let list: String
  let lock = NSLock()
  var open: [String: [Connection]] = [:]
  public var refused = 0
  public init(endpoint: Endpoint, daemon: any Way, list: String) {
    self.endpoint = endpoint; self.daemon = daemon; self.list = list
  }
  func allowed() -> Set<String> {
    Set(((try? String(contentsOfFile: list, encoding: .utf8)) ?? "").split(separator: "\n").map(String.init))
  }
  public func run() async {
    Task { [self] in
      while true {
        try? await Task.sleep(for: .milliseconds(200))
        let ok = allowed()
        lock.withLock {
          for (id, cs) in open where !ok.contains(id) {
            cs.forEach { try? $0.close(errorCode: 1, reason: Data()) }
            open[id] = nil
          }
        }
      }
    }
    while let incoming = await endpoint.acceptNext() {
      Task { [self] in
        guard let c = try? await incoming.accept().connect() else { return }
        let id = c.remoteId().description
        guard allowed().contains(id) else {
          refused += 1
          print("{\"refused\":\"\(id.prefix(8))\"}"); fflush(stdout)
          try? c.close(errorCode: 1, reason: Data()); return
        }
        lock.withLock { open[id, default: []].append(c) }
        while let b = try? await c.acceptBi() { Task { await self.join(IrohStream(b)) } }
        lock.withLock { open[id]?.removeAll { $0.stableId() == c.stableId() } }
      }
    }
  }
  func join(_ a: IrohStream) async {
    guard let b = try? await daemon.open() else { a.abort(); return }
    await joinStreams(a, b)
    b.abort()
  }
}

/// Passes bytes both ways until both have ended.
public func joinStreams(_ a: any ByteStream, _ b: any ByteStream) async {
  await withTaskGroup(of: Void.self) { g in
    g.addTask { await pump(a, b) }
    g.addTask { await pump(b, a) }
  }
}

func pump(_ from: any ByteStream, _ to: any ByteStream) async {
  do {
    while true {
      let d = try await from.read()
      if d.isEmpty { try await to.finish(); return }
      try await to.write(d)
    }
  } catch { to.abort() }
}

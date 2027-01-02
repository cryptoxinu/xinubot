import Foundation
import Network

/// One two-way stream of bytes to the daemon. A stream carries one HTTP request or one WebSocket.
public protocol ByteStream: Sendable {
  /// Empty at the end.
  func read() async throws -> Data
  func write(_ data: Data) async throws
  func finish() async throws
  func abort()
}

/// A way to one daemon. Nothing above this knows which one it is.
public protocol Way: Sendable {
  func open() async throws -> any ByteStream
}

public struct Failure: Error, CustomStringConvertible {
  public let description: String
  public init(_ d: String) { description = d }
}

/// TCP, TLS or a Unix socket.
public struct SocketWay: Way {
  let endpoint: NWEndpoint
  let tls: Bool
  public init(host: String, port: UInt16, tls: Bool) {
    endpoint = .hostPort(host: .init(host), port: .init(rawValue: port)!)
    self.tls = tls
  }
  public init(unix path: String) { endpoint = .unix(path: path); tls = false }
  /// A port of this Mac, or the path of a socket.
  public init(local: String) {
    if local.hasPrefix("/") { self.init(unix: local) } else { self.init(host: "127.0.0.1", port: UInt16(local)!, tls: false) }
  }
  public func open() async throws -> any ByteStream {
    let c = NWConnection(to: endpoint, using: tls ? .tls : .tcp)
    return try await withCheckedThrowingContinuation { k in
      nonisolated(unsafe) var done = false
      c.stateUpdateHandler = { s in
        guard !done else { return }
        switch s {
        case .ready: done = true; k.resume(returning: SocketStream(c))
        case .failed(let e), .waiting(let e): done = true; c.cancel(); k.resume(throwing: e)
        default: break
        }
      }
      c.start(queue: DispatchQueue(label: "socket"))
    }
  }
}

final class SocketStream: ByteStream, @unchecked Sendable {
  let c: NWConnection
  nonisolated(unsafe) var ended = false
  init(_ c: NWConnection) { self.c = c }
  func read() async throws -> Data {
    if ended { return Data() }
    return try await withCheckedThrowingContinuation { k in
      c.receive(minimumIncompleteLength: 1, maximumLength: 256 * 1024) { [self] d, _, end, e in
        if end { ended = true }
        if let d, !d.isEmpty { k.resume(returning: d) }
        else if let e, !end { k.resume(throwing: e) }
        else { k.resume(returning: Data()) }
      }
    }
  }
  func write(_ data: Data) async throws {
    try await withCheckedThrowingContinuation { (k: CheckedContinuation<Void, any Error>) in
      c.send(content: data, completion: .contentProcessed { e in
        if let e { k.resume(throwing: e) } else { k.resume() }
      })
    }
  }
  func finish() async throws {
    try await withCheckedThrowingContinuation { (k: CheckedContinuation<Void, any Error>) in
      c.send(content: nil, contentContext: .finalMessage, isComplete: true, completion: .contentProcessed { e in
        if let e { k.resume(throwing: e) } else { k.resume() }
      })
    }
  }
  func abort() { c.cancel() }
}

/// A port of this Mac that hands over each connection as a stream. Gives the port that the system chose.
public func listenLocally(_ take: @escaping @Sendable (any ByteStream) -> Void) async throws -> UInt16 {
  let only = NWParameters.tcp
  only.requiredLocalEndpoint = .hostPort(host: "127.0.0.1", port: .any)
  let listener = try NWListener(using: only)
  listener.newConnectionHandler = { c in
    c.start(queue: DispatchQueue(label: "caller"))
    take(SocketStream(c))
  }
  return try await withCheckedThrowingContinuation { k in
    nonisolated(unsafe) var done = false
    // The handler keeps the listener for as long as the program runs.
    listener.stateUpdateHandler = { s in
      guard !done else { return }
      switch s {
      case .ready: done = true; k.resume(returning: listener.port!.rawValue)
      case .failed(let e), .waiting(let e): done = true; k.resume(throwing: e)
      default: break
      }
    }
    listener.start(queue: DispatchQueue(label: "listener"))
  }
}

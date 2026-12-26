import Foundation
import XinuProtocol

public enum LinkError: Error, Sendable, Equatable {
  /// This build has no library for the link yet.
  case notBuilt
  /// Neither a relay nor the other side answered in time.
  case noAnswer
  /// A relay answers, and the other side is not there.
  case away
  /// The other side has the key that was dialled, and this side's key is not on its list. `word` is what it says about
  /// it: the daemon's signature when the device was revoked.
  case notListed(word: String?)
  /// The connection or the stream ended before its time.
  case cut
  /// The other side has the link, and nothing behind it answers.
  case noDaemon
  case badKey
}

/// Why a stream was ended before both sides had finished.
public enum StreamEnd: UInt64, Sendable {
  case done = 0
  case cut = 1
  case noDaemon = 2
}

/// One two-way stream of bytes. It carries one HTTP request or one WebSocket.
public protocol ByteStream: Sendable {
  /// What came, at most `LinkLimits.piece` bytes. Empty at the end of what the other side sends.
  func read() async throws -> Data
  /// Returns when the way took it, so that a slow reader slows the writer.
  func write(_ data: Data) async throws
  /// No more comes from this side. The other direction goes on.
  func finish() async throws
  /// Ends both directions at once. Whoever still reads or writes gets an error.
  func abort(_ why: StreamEnd)
}

/// How a connection ended.
public enum LinkClose: Sendable, Equatable {
  case done
  case notListed(word: String?)
  case lost
}

/// A connection between two keys. The handshake proved who is at the other end.
public protocol LinkConnection: Sendable {
  var peer: LinkKey { get }
  /// Without a relay in between.
  var isDirect: Bool { get }
  /// The present word on `isDirect`, then each change. It ends with the connection.
  func ways() -> AsyncStream<Bool>
  func open() async throws -> any ByteStream
  /// The next stream that the other side opens. Nil when the connection has ended.
  func next() async -> (any ByteStream)?
  func close(_ why: LinkClose)
  /// Returns when the connection has ended, or when the task that waits was cancelled.
  func ended() async -> LinkClose
}

/// Somebody calls. Nothing is known for certain before the handshake.
public protocol LinkCall: Sendable {
  /// The key that the relay names, if there is one. It is a claim.
  var claimed: LinkKey? { get }
  func answer() async throws -> any LinkConnection
  func drop()
}

/// One place in the network with one key, on one relay at most.
public protocol LinkEndpoint: Sendable {
  var id: LinkKey { get }
  /// The relay has this side on its list.
  var isOnRelay: Bool { get }
  /// The present word on `isOnRelay`, then each change.
  func places() -> AsyncStream<Bool>
  /// Dials this key and no other. An implementation need not end when its task is cancelled; `limited` lets go of it.
  func dial(_ key: LinkKey) async throws -> any LinkConnection
  /// Nil once it is closed.
  func next() async -> (any LinkCall)?
  func close()
}

/// The library that carries the link. Nothing above this protocol knows which one it is.
public protocol LinkCarrier: Sendable {
  /// `accepts` is of the host's side, which others may call.
  func endpoint(
    secret: Data, relay: LinkRelay?, accepts: Bool
  ) async throws -> any LinkEndpoint
}

public enum LinkLimits {
  /// The most that one read gives, and so what each direction of a stream holds.
  public static let piece = 64 * 1024
  /// One way's time to answer (contracts, 13.18).
  public static let dial: Duration = .seconds(5)
  /// Handshakes with callers who may be strangers: at once, and in a second (rule 3).
  public static let strangersAtOnce = 64
  public static let strangersPerSecond = 200
  /// Of one key.
  public static let connections = 16
  public static let streams = 64
  /// What is under way when a key leaves the list has this long for its last word.
  public static let lastWord: Duration = .milliseconds(250)
}

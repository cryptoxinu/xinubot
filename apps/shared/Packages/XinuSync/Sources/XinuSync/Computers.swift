import Foundation
import XinuProtocol
import XinuSigning
import XinuStore

/// One device in front of one computer of a bot: its pictures, what is said of it, and what the owner does there.
/// Nothing of it is kept on this device (rule 15 of L54).
public protocol ComputerWire: Sendable {
  func send(_ ask: ComputerAsk) async throws
  /// The next word, with the picture that belongs to it.
  func next() async throws -> ComputerWord
  func close()
}

public struct ComputerWord: Sendable, Equatable {
  public let tell: ComputerTell
  public let picture: Data?

  public init(_ tell: ComputerTell, picture: Data? = nil) {
    self.tell = tell
    self.picture = picture
  }
}

/// `WS /computer/{id}`. One caller reads, and any may send.
final class ComputerLine: ComputerWire {
  private let socket: any Socket

  init(_ socket: any Socket) { self.socket = socket }

  func send(_ ask: ComputerAsk) async throws {
    try await socket.send(String(decoding: Daemon.bytes(ask), as: UTF8.self))
  }

  func next() async throws -> ComputerWord {
    let text = try await socket.receive()
    let tell = try JSONDecoder().decode(ComputerTell.self, from: Data(text.utf8))
    let size: Int
    switch tell {
    case .frame(let frame): size = frame.bytes
    case .step(let step): size = step.bytes
    default: return ComputerWord(tell)
    }
    guard case .bytes(let data) = try await socket.next(), data.count == size else {
      throw DaemonError.unreadable
    }
    return ComputerWord(tell, picture: data)
  }

  func close() { socket.close() }
}

/// Stays in the memory of this device for as long as its take lasts, and goes nowhere. Its hash is signed with the take,
/// and what is made from it lets the same device go on after a lost line (rule 31 of L54).
public struct TakeSecret: Sendable {
  public let hash: Sha256
  private let key: Data

  public init() {
    var random = SystemRandomNumberGenerator()
    let secret = Data((0..<32).map { _ in UInt8.random(in: .min ... .max, using: &random) })
    hash = sha256Hex(secret)
    let digits = Array(hash.utf8)
    key = Data(
      stride(from: 0, to: digits.count, by: 2).compactMap {
        UInt8(String(decoding: digits[$0..<$0 + 2], as: UTF8.self), radix: 16)
      })
  }

  public func proof(
    computer: ComputerId, takeId: String, gen: Int, fresh: String
  ) throws -> String {
    try resumeProof(key, computer: computer, takeId: takeId, gen: gen, fresh: fresh)
  }
}

/// How much the way to the Mac carries now.
public enum ComputerWay: Sendable, Equatable { case home, costly, relay }

/// What the view of a computer needs of the open app.
@MainActor
public protocol ComputerHost: AnyObject {
  var link: LinkState { get }
  var canApprove: Bool { get }
  var deviceId: DeviceId { get }
  var computerWay: ComputerWay { get }
  /// It counts what changed at any of them.
  var computerNews: Int { get }
  func computers() async throws -> [ComputerInfo]
  func wake(_ computer: ComputerId) async throws
  func sleep(_ computer: ComputerId) async throws
  func watch(_ computer: ComputerId) async throws -> any ComputerWire
  func signTake(
    _ take: OwnerTakeover, reason: String, ifStill isAsked: Workspace.StillAsked
  ) async throws -> OwnerSigned
}

extension Workspace: ComputerHost {
  public var computerWay: ComputerWay {
    switch connection.way {
    case .own, .free: .relay
    default: connection.isCostly ? .costly : .home
    }
  }

  public var computerNews: Int { news.computers }

  public func computers() async throws -> [ComputerInfo] {
    let answer: ComputersAnswer = try await read("/computers")
    return answer.computers
  }

  public func wake(_ computer: ComputerId) async throws {
    try await now(Mutation(kind: .other, route: "POST /computers/\(computer)/start"))
  }

  /// It is refused while a bot is at work there.
  public func sleep(_ computer: ComputerId) async throws {
    try await now(Mutation(kind: .other, route: "POST /computers/\(computer)/stop"))
  }

  /// Looks at one. It takes a live, verified link, and ends with `close`.
  public func watch(_ computer: ComputerId) async throws -> any ComputerWire {
    ComputerLine(try await engine.line("/computer/\(computer)"))
  }
}

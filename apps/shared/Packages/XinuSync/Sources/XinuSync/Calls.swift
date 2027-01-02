import Foundation
import XinuProtocol
import XinuStore

/// What the stream says of the calls that run. Nothing of it is kept on this device: who was away reads the text anew.
public enum CallNews: Sendable, Equatable {
  /// The link is live anew, and lines may have come without this device.
  case linked
  /// The newest lines of one call.
  case now(CallNow)
}

/// Passes on what the stream says of the calls, in its order, to every page that reads along.
@MainActor
public final class CallFeed {
  private var listeners: [UUID: AsyncStream<CallNews>.Continuation] = [:]

  public init() {}

  public var news: AsyncStream<CallNews> {
    let (stream, continuation) = AsyncStream.makeStream(of: CallNews.self)
    let id = UUID()
    listeners[id] = continuation
    continuation.onTermination = { [weak self] _ in
      Task { @MainActor in self?.listeners[id] = nil }
    }
    return stream
  }

  public func say(_ news: CallNews) {
    for listener in listeners.values { listener.yield(news) }
  }
}

/// The sound of one call on this device: what it hears of it, and what the owner says into it. Nothing of it is kept.
public protocol CallWire: Sendable {
  func send(_ ask: CallSoundAsk) async throws
  /// The next word, with the sound that belongs to it.
  func next() async throws -> CallWord
  func close()
}

public struct CallWord: Sendable, Equatable {
  public let tell: CallSoundTell
  public let sound: Data?

  public init(_ tell: CallSoundTell, sound: Data? = nil) {
    self.tell = tell
    self.sound = sound
  }
}

/// `WS /calls/{id}/sound`. One caller reads, and any may send.
final class CallSoundLine: CallWire {
  private let socket: any Socket

  init(_ socket: any Socket) { self.socket = socket }

  func send(_ ask: CallSoundAsk) async throws {
    try await socket.send(String(decoding: Daemon.bytes(ask), as: UTF8.self))
  }

  func next() async throws -> CallWord {
    let text = try await socket.receive()
    let tell = try JSONDecoder().decode(CallSoundTell.self, from: Data(text.utf8))
    guard case .sound(let sound) = tell else { return CallWord(tell) }
    guard case .bytes(let data) = try await socket.next(), data.count == sound.bytes else {
      throw DaemonError.unreadable
    }
    return CallWord(tell, sound: data)
  }

  func close() { socket.close() }
}

/// What the pages of the calls need of the open app.
@MainActor
public protocol CallsHost: AnyObject {
  var link: LinkState { get }
  var canApprove: Bool { get }
  var callNews: AsyncStream<CallNews> { get }
  /// The card of a call, now and at every change. Nil: this device does not have it.
  func card(ofCall id: ActionId) -> AsyncStream<CardRecord?>
  func text(ofCall id: ActionId, after rev: Int) async throws -> CallText
  func sound(ofCall id: ActionId) async throws -> any CallWire
  /// The owner speaks in a call through this device, or does so no more. `hangsUp` ends it from the cover of a locked app.
  func line(isOn: Bool, hangsUp: (@MainActor () async -> Void)?)
  func callsView() async throws -> CallsView
  func choose(_ choice: CallsChoice) async throws -> CallsView
  func say(_ number: CallsNumber) async throws -> CallsView
  func offer(_ wish: PhoneLineWish) async throws -> PhoneLineOffer
  func offer(_ wish: AnsweringWish) async throws -> AnsweringOffer
  func endLine() async throws -> CallsView
  func endAnswering() async throws -> CallsView
  /// Takes a live, verified link, or fails.
  func now(_ mutation: Mutation) async throws -> JSONValue
  /// Goes by itself while the app is locked and its sync stands still, or fails.
  func alone(_ mutation: Mutation) async throws
}

extension Workspace: CallsHost {
  public var callNews: AsyncStream<CallNews> { calls.news }

  public func card(ofCall id: ActionId) -> AsyncStream<CardRecord?> { store.observeCall(id) }

  public func text(ofCall id: ActionId, after rev: Int) async throws -> CallText {
    try await read("/calls/\(id)/text?after=\(rev)")
  }

  /// Hears one call. It takes a live, verified link, and ends with `close`.
  public func sound(ofCall id: ActionId) async throws -> any CallWire {
    CallSoundLine(try await engine.line("/calls/\(id)/sound"))
  }

  public func callsView() async throws -> CallsView { try await read("/calls") }

  public func choose(_ choice: CallsChoice) async throws -> CallsView {
    try await order("choice", choice)
  }

  public func say(_ number: CallsNumber) async throws -> CallsView {
    try await order("number", number)
  }

  public func offer(_ wish: PhoneLineWish) async throws -> PhoneLineOffer {
    try await order("line/offer", wish)
  }

  public func offer(_ wish: AnsweringWish) async throws -> AnsweringOffer {
    try await order("answering/offer", wish)
  }

  public func endLine() async throws -> CallsView { try await order("line/off") }

  public func endAnswering() async throws -> CallsView { try await order("answering/off") }

  /// Each has an operation of its own, which the engine puts in.
  private func order<Answer: Decodable>(
    _ path: String, _ body: (any Encodable)? = nil
  ) async throws -> Answer {
    var fields: JSONObject = [:]
    if let body, case .object(let said) = try json(body) { fields = said }
    fields["clientOpId"] = nil
    let answer = try await now(
      Mutation(kind: .other, route: "POST /calls/\(path)", body: fields))
    return try JSONDecoder().decode(Answer.self, from: JSONEncoder().encode(answer))
  }
}

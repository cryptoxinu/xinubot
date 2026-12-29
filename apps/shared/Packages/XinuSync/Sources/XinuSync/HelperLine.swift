import Foundation
import Synchronization
import XinuProtocol
import XinuSecurity
import XinuSigning

/// What a further Mac of the owner does for the host (R-683). It asks the owner nothing and approves nothing.
public protocol HelperWork: Sendable {
  /// The host knows this Mac now, and hears from now on what `line` tells it.
  func began(_ line: HelperLine) async
  func answer(_ method: HelperMethod, _ params: JSONValue) async -> Result<JSONValue, HelperRefusal>
  /// A word that wants no answer. They come one after the other, as they were said.
  func hears(_ method: HelperMethod, _ params: JSONValue) async
  /// The network as this Mac sees it now. It is said again and again, and by its answer the line is known to live.
  func network() async -> NetworkSeen
  /// The line has ended, however that was. Nothing that ran for the host runs on.
  func ended() async
  /// The pairing is over. Nothing that was kept for the host stays here.
  func forget() async throws
  func receiveTrust(_ body: Data, host: String) async throws
}

extension HelperWork {
  public func receiveTrust(_ body: Data, host: String) async throws {}
}

public struct HelperRefusal: Error, Sendable, Equatable {
  public let code: ErrorCode
  /// Written by us, with nothing in it of what was asked.
  public let message: String

  public init(_ code: ErrorCode, _ message: String) {
    self.code = code
    self.message = message
  }
}

/// The line of a further Mac to its host: JSON-RPC 2.0, one object a message, both ways (`daemon/src/nodes/session.ts`).
/// What waits when it ends fails, and nothing that was not sent is sent later.
public final class HelperLine: Sendable {
  /// How often the host is asked whether it is still there, and how long it may be silent.
  static let pulse: Duration = .seconds(20)
  static let silence: Duration = .seconds(45)
  /// How many bytes may wait to go out. Behind a host that does not keep up the line ends, and nothing piles up here.
  static let mostWaiting = 16 * 1024 * 1024

  private struct State {
    var next: Int64 = 1
    var waiting: [Int64: CheckedContinuation<JSONValue, any Error>] = [:]
    var hasEnded = false
    var queued = 0
    var lastFrame: Duration = .zero
  }

  private let socket: any Socket
  private let clock: any Clock<Duration>
  private let state = Mutex(State())
  private let elapsed: @Sendable () -> Duration

  private static func elapsed<C: Clock>(since clock: C) -> @Sendable () -> Duration
  where C.Duration == Duration {
    let start = clock.now
    return { start.duration(to: clock.now) }
  }
  /// One at a time and in order: a line of the house never overtakes another.
  private let lines: AsyncStream<String>
  private let out: AsyncStream<String>.Continuation

  init(_ socket: any Socket, clock: any Clock<Duration>) {
    self.socket = socket
    self.clock = clock
    self.elapsed = Self.elapsed(since: clock)
    (lines, out) = AsyncStream.makeStream()
  }

  /// A word that wants no answer. After the end of the line it goes nowhere.
  public func tell(_ method: HelperMethod, _ params: some Encodable) {
    guard let params = try? Self.json(params) else { return }
    send(["method": .string(method.rawValue), "params": params])
  }

  /// A word that waits for its answer. It throws when the host refuses it, and when the line ends first.
  public func ask(_ method: HelperMethod, _ params: some Encodable) async throws -> JSONValue {
    try await call(method, params)
  }

  /// Until the line ends, by whichever side. `opened`: the host has answered the greeting.
  func run(
    _ work: any HelperWork, identity: Identity, hello: NodeHelloParams,
    opened: @escaping @Sendable () async -> Void
  ) async throws {
    let end = await withTaskCancellationHandler {
      await withTaskGroup(of: Result<Part, any Error>.self) { group in
        group.addTask { await Self.result(.line) { try await self.write() } }
        group.addTask { await Self.result(.line) { try await self.read(work) } }
        group.addTask { await Self.result(.line) { try await self.staysAlive(work) } }
        group.addTask {
          await Self.result(.greeting) {
            let response = try await self.call(.nodeHello, hello)
            try await self.accept(response, work, identity, hello)
            await opened()
            await work.began(self)
          }
        }
        // Whichever of the others ends first ends the line, and so does a greeting that failed.
        var first: Result<Part, any Error> = .success(.line)
        for await one in group {
          first = one
          if case .success(.greeting) = one { continue }
          break
        }
        self.end()
        group.cancelAll()
        return first
      }
    } onCancel: {
      self.end()
    }
    await work.ended()
    try Task.checkCancellation()
    _ = try end.get()
  }

  private func accept(
    _ response: JSONValue, _ work: any HelperWork, _ identity: Identity, _ hello: NodeHelloParams
  ) async throws {
    struct Binding: Decodable {
      let kind: String
      let deviceId: String
      let challenge: String
      struct Keys: Decodable { let epoch: Int }
      let approvals: Keys
    }
    guard case .object(let result) = response, case .object(let signed)? = result["approved"] else {
      throw TransportError.hostSilent
    }
    // Older peers have no house data. A house worker requires a signed bundle before it can start.
    if signed.isEmpty { return try await work.receiveTrust(Data(), host: "") }
    guard case .string(let body)? = signed["body"], case .string(let host)? = signed["hostPub"],
      case .string(let signature)? = signed["signature"],
      case .string(let proof)? = signed["proof"],
      verifySignature("house-trust-v1\n\(host)\n\(body)", proof, identity.daemonPub),
      verifySignature(body, signature, host),
      let binding = try? JSONDecoder().decode(Binding.self, from: Data(body.utf8)),
      binding.kind == "house-trust-v1", binding.deviceId == identity.deviceId,
      binding.challenge == hello.challenge, binding.approvals.epoch == identity.epoch
    else { throw TransportError.hostSilent }
    try await work.receiveTrust(Data(body.utf8), host: host)
  }

  private enum Part { case greeting, line }

  private static func result(
    _ part: Part, _ work: () async throws -> Void
  ) async -> Result<Part, any Error> {
    do {
      try await work()
      return .success(part)
    } catch { return .failure(error) }
  }

  private func write() async throws {
    for await line in lines {
      try await socket.send(line)
      state.withLock { $0.queued -= line.utf8.count }
    }
  }

  private func read(_ work: any HelperWork) async throws {
    try await withThrowingDiscardingTaskGroup { group in
      while true {
        let text = try await socket.receive()
        state.withLock { $0.lastFrame = elapsed() }
        guard let message = try? JSONDecoder().decode(JSONObject.self, from: Data(text.utf8)) else {
          throw TransportError.hostSilent
        }
        guard case .string(let name)? = message["method"] else {
          answered(message)
          continue
        }
        let method = HelperMethod(rawValue: name)
        let params = message["params"] ?? .object([:])
        if let id = message["id"], id != .null {
          group.addTask {
            let answer: Result<JSONValue, HelperRefusal> =
              if let method { await work.answer(method, params) } else {
                .failure(.init(.unsupported, "no such operation"))
              }
            self.answer(id, answer)
          }
        } else if let method {
          await work.hears(method, params)
        }
      }
    }
  }

  /// The host says nothing while there is nothing to do, and a line can die without a word, as in a Mac that slept.
  private func staysAlive(_ work: any HelperWork) async throws {
    var next = elapsed() + Self.pulse
    while true {
      let deadline = state.withLock { $0.lastFrame } + Self.silence
      try await clock.sleep(for: max(.zero, min(next, deadline) - elapsed()))
      let now = elapsed()
      guard now < state.withLock({ $0.lastFrame }) + Self.silence else {
        throw TransportError.hostSilent
      }
      guard now >= next else { continue }
      next = now + Self.pulse
      let seen = await work.network()
      send([
        "id": .integer(0), "method": .string(HelperMethod.nodeHouseMoved.rawValue),
        "params": try Self.json(seen),
      ])
    }
  }

  private func call(_ method: HelperMethod, _ params: some Encodable) async throws -> JSONValue {
    let params = try Self.json(params)
    return try await withCheckedThrowingContinuation { one in
      let id: Int64? = state.withLock { state in
        guard !state.hasEnded else { return nil }
        defer { state.next += 1 }
        state.waiting[state.next] = one
        return state.next
      }
      guard let id else { return one.resume(throwing: TransportError.hostSilent) }
      send(["id": .integer(id), "method": .string(method.rawValue), "params": params])
    }
  }

  private func answered(_ message: JSONObject) {
    guard case .integer(let id)? = message["id"],
      let one = state.withLock({ $0.waiting.removeValue(forKey: id) })
    else { return }
    // Why it refused is of no use here: the line begins anew, and the host says there what is wrong.
    if message["error"] != nil { return one.resume(throwing: TransportError.hostSilent) }
    one.resume(returning: message["result"] ?? .null)
  }

  private func answer(_ id: JSONValue, _ answer: Result<JSONValue, HelperRefusal>) {
    switch answer {
    case .success(let value): send(["id": id, "result": value])
    case .failure(let why):
      let body = ErrorBody(code: why.code, message: why.message, retryable: why.code == .timeout)
      let error: JSONObject = [
        "code": .integer(-32000), "message": .string(why.message),
        "data": (try? Self.json(body)) ?? .null,
      ]
      send(["id": id, "error": .object(error)])
    }
  }

  private func send(_ fields: JSONObject) {
    var message = fields
    message["jsonrpc"] = .string("2.0")
    guard let data = try? JSONEncoder().encode(message) else { return }
    let isTooMuch = state.withLock { state in
      state.queued += data.count
      return state.queued > Self.mostWaiting
    }
    if isTooMuch { return out.finish() }
    out.yield(String(decoding: data, as: UTF8.self))
  }

  private func end() {
    let waiting = state.withLock { state in
      defer { state.waiting = [:] }
      state.hasEnded = true
      return Array(state.waiting.values)
    }
    out.finish()
    socket.close()
    for one in waiting { one.resume(throwing: TransportError.hostSilent) }
  }

  private static func json(_ value: some Encodable) throws -> JSONValue {
    try JSONDecoder().decode(JSONValue.self, from: JSONEncoder().encode(value))
  }
}

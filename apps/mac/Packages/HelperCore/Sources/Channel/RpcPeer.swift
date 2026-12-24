import Foundation
import XinuProtocol

/// What the helper asks the daemon.
public protocol DaemonCalling: Sendable {
  func ask(_ method: HelperMethod, _ params: JSONValue) async throws -> JSONValue
}

extension DaemonCalling {
  public func call<T: Decodable>(
    _ method: HelperMethod, _ params: some Encodable, as type: T.Type = T.self
  ) async throws -> T {
    try fromJSON(T.self, try await ask(method, try jsonValue(params)))
  }
}

/// The helper's end of the channel: JSON-RPC 2.0, one object a line, both ways (contracts, section 8).
public actor RpcPeer: DaemonCalling {
  public typealias Handler = @Sendable (HelperMethod, JSONValue) async throws -> JSONValue

  /// Requests of the daemon that are being answered at once.
  static let maxOpen = 64

  private let channel: LineChannel
  private let clock: any HostClock
  private let handler: Handler
  private var waiting: [Int: CheckedContinuation<Answer, any Error>] = [:]
  private var next = 1
  private var open = 0

  public init(channel: LineChannel, clock: any HostClock, handler: @escaping Handler) {
    self.channel = channel
    self.clock = clock
    self.handler = handler
  }

  /// Serves the channel until it ends, and says why it did.
  public func run() async -> LineChannel.End {
    for await line in channel.lines { take(line) }
    for (_, one) in waiting { one.resume(throwing: Self.gone) }
    waiting.removeAll()
    return channel.ended ?? .exit
  }

  private static let gone = HelperFailure(.toolFailed, "the daemon went away")
  /// It was sent, so a call that changes something may have been carried out. Nobody repeats such a one unseen.
  private static func unanswered(_ method: HelperMethod, _ failure: HelperFailure) -> HelperFailure
  {
    HelperSchema.shared.changes(method)
      ? HelperFailure(.outcomeUnknown, "Xinu Bot did not say whether that was done") : failure
  }

  public func ask(_ method: HelperMethod, _ params: JSONValue) async throws -> JSONValue {
    try HelperSchema.shared.check(method, from: "helper", params: params)
    let seconds: Double = method == .daemonPairingConfirm ? 120 : 10
    guard channel.ended == nil else { throw Self.gone }
    let answer: Answer
    do {
      answer = try await within(seconds: seconds, clock) { try await self.exchange(method, params) }
    } catch let failure as HelperFailure {
      throw Self.unanswered(method, failure)
    }
    switch answer {
    case .refused(let failure): throw failure
    case .result(let value):
      do {
        try HelperSchema.shared.check(method, result: value)
      } catch let failure as HelperFailure {
        throw Self.unanswered(method, failure)
      }
      return value
    }
  }

  /// What the daemon said. Anything else is no answer.
  private enum Answer: Sendable {
    case result(JSONValue)
    case refused(HelperFailure)
  }

  private func exchange(_ method: HelperMethod, _ params: JSONValue) async throws -> Answer {
    guard channel.ended == nil else { throw Self.gone }
    let id = next
    next += 1
    return try await withTaskCancellationHandler {
      try await withCheckedThrowingContinuation { one in
        guard !Task.isCancelled else { return one.resume(throwing: CancellationError()) }
        waiting[id] = one
        send([
          "jsonrpc": .string("2.0"), "id": .integer(Int64(id)),
          "method": .string(method.rawValue), "params": params,
        ])
      }
    } onCancel: {
      Task { await self.forget(id) }
    }
  }

  private func forget(_ id: Int) {
    waiting.removeValue(forKey: id)?.resume(throwing: CancellationError())
  }

  private func take(_ line: Data) {
    guard let message = try? JSONDecoder().decode(JSONValue.self, from: line),
      case .object(let fields) = message, fields["jsonrpc"] == .string("2.0")
    else { return refuse(.null, -32600, HelperFailure(.invalidArgument, "not a request")) }
    guard let method = fields["method"] else { return answered(fields) }
    let id = fields["id"] ?? .null
    switch id {
    case .integer, .string: break
    default:
      return refuse(.null, -32600, HelperFailure(.invalidArgument, "a request needs an id"))
    }
    // A misspelt `params` would otherwise be a request without any.
    guard fields.keys.allSatisfy(["jsonrpc", "id", "method", "params"].contains) else {
      return refuse(id, -32600, HelperFailure(.invalidArgument, "a request has no such field"))
    }
    guard case .string(let name) = method, let known = HelperMethod(rawValue: name) else {
      return refuse(id, -32601, HelperFailure(.unsupported, "no such operation"))
    }
    guard open < Self.maxOpen else {
      return refuse(id, -32000, HelperFailure(.conflict, "too many requests are open"))
    }
    open += 1
    let params = fields["params"] ?? .object([:])
    Task {
      defer { open -= 1 }
      do {
        try HelperSchema.shared.check(known, from: "daemon", params: params)
        let result = try await handler(known, params)
        send(["jsonrpc": .string("2.0"), "id": id, "result": result])
      } catch let failure as HelperFailure {
        refuse(id, -32000, failure)
      } catch {
        // What went wrong may hold content, so only the operation is named.
        refuse(id, -32000, HelperFailure(.toolFailed, "\(name) failed"))
      }
    }
  }

  private func answered(_ fields: JSONObject) {
    // An answer after its time, or to nothing we asked, changes nothing.
    guard case .integer(let id)? = fields["id"], let one = waiting.removeValue(forKey: Int(id))
    else { return }
    guard let error = fields["error"] else {
      return one.resume(returning: .result(fields["result"] ?? .null))
    }
    if case .object(let error) = error, let data = error["data"],
      let body = try? fromJSON(ErrorBody.self, data)
    {
      one.resume(returning: .refused(.init(body.code, body.message, details: body.details)))
    } else {
      one.resume(returning: .refused(.init(.toolFailed, "the daemon failed")))
    }
  }

  private func refuse(_ id: JSONValue, _ number: Int64, _ failure: HelperFailure) {
    let data = (try? jsonValue(failure.body)) ?? .null
    send([
      "jsonrpc": .string("2.0"), "id": id,
      "error": .object([
        "code": .integer(number), "message": .string(failure.message), "data": data,
      ]),
    ])
    if failure.endsChannel { channel.closeAfterWrites(.version) }
  }

  private func send(_ message: JSONObject) {
    let encoder = JSONEncoder()
    encoder.outputFormatting = .withoutEscapingSlashes
    guard let line = try? encoder.encode(JSONValue.object(message)) else { return }
    if line.count <= LineChannel.maxLine {
      channel.send(line)
    } else if message["result"] != nil {
      refuse(message["id"] ?? .null, -32000, HelperFailure(.toolFailed, "the answer is too long"))
    }
  }
}

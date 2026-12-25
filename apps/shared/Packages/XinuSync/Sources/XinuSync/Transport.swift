import Foundation
import Network
import Synchronization
import XinuStore

public struct WireRequest: Sendable {
  public let method: String
  /// With query, without host.
  public let path: String
  public var headers: [String: String]
  public var body: Data
  /// Of a larger answer nothing but its head is loaded. Nil takes any.
  var largestAnswer: Int?
}

/// The answer has this many bytes, which is more than may be loaded here.
public struct AnswerTooLarge: Error, Equatable {
  public let size: Int

  public init(size: Int) { self.size = size }
}

public struct WireAnswer: Sendable {
  public let status: Int
  /// Names in lower case.
  public let headers: [String: String]
  public let body: Data

  public init(status: Int, headers: [String: String], body: Data) {
    self.status = status
    self.headers = headers
    self.body = body
  }
}

extension WireAnswer {
  init(_ response: URLResponse?, _ body: Data) throws {
    guard let response = response as? HTTPURLResponse else { throw TransportError.hostSilent }
    var headers: [String: String] = [:]
    for (name, value) in response.allHeaderFields {
      if let name = name as? String, let value = value as? String {
        headers[name.lowercased()] = value
      }
    }
    self.init(status: response.statusCode, headers: headers, body: body)
  }
}

public enum TransportError: Error, Equatable {
  /// This device has no connection at all.
  case noInternet
  /// It has one, and the host cannot be reached.
  case hostSilent
  case closed(Int)
}

public protocol Socket: Sendable {
  /// A header of the answer that opened it. There is one from the first frame on.
  func header(_ name: String) -> String?
  func send(_ text: String) async throws
  func receive() async throws -> String
  func close()
}

public enum PathState: Sendable, Equatable {
  case noInternet
  /// There is internet, and no way to the host.
  case unreachable
  case open
}

/// The way to one host, and the only door to the network in the app. Whatever leads there is hidden behind it. Tests put
/// a fake daemon in its place.
public protocol Transport: Sendable {
  var path: PathState { get }
  /// A value each time the way becomes another one, as from Wi-Fi to cellular, also when its state stays the same.
  var pathChanges: AsyncStream<PathState> { get }
  /// Whether each byte costs the owner something, as over mobile data.
  var isCostly: Bool { get }
  func send(_ request: WireRequest) async throws -> WireAnswer
  func open(_ request: WireRequest) async throws -> any Socket
  /// Sends a file as the body and tells how far it is. The answer comes with the nonce of the request it belongs to: a
  /// transfer that the system went on with while the app was away was signed before.
  func upload(
    _ request: WireRequest, _ file: Store.OwnFile, name: String, nonce: String,
    share: @escaping @Sendable (Double) -> Void
  ) async throws -> (answer: WireAnswer, nonce: String)
  /// Nothing needs the transfers of this name any more, nor those of its parts (`name-3`), nor what became of them.
  func endUpload(_ name: String) async
}

extension Transport {
  public var isCostly: Bool { false }
}

/// Plain HTTPS to the address in the code.
public struct URLSessionTransport: Transport {
  private let base: URL
  private let session: URLSession
  private let carrier: UploadCarrier
  private let watch = PathWatch()

  public var path: PathState { watch.path }
  public var pathChanges: AsyncStream<PathState> { watch.changes }
  public var isCostly: Bool { watch.isCostly }

  /// `carrier` goes on with uploads while the app is not in front. Without one they end with the app.
  public init?(host: String, carrier: UploadCarrier = UploadCarrier()) {
    var scheme = "https"
    #if DEBUG
      // The scripted server of the tests speaks plain HTTP on this machine.
      if host.hasPrefix("127.0.0.1:") { scheme = "http" }
    #endif
    guard let base = URL(string: "\(scheme)://\(host)") else { return nil }
    self.base = base
    self.carrier = carrier
    let configuration = URLSessionConfiguration.ephemeral
    configuration.urlCache = nil
    configuration.httpCookieStorage = nil
    configuration.urlCredentialStorage = nil
    configuration.timeoutIntervalForRequest = 20
    configuration.waitsForConnectivity = false
    session = URLSession(
      configuration: configuration, delegate: NoRedirects(), delegateQueue: nil)
  }

  private func url(_ request: WireRequest, scheme: String? = nil) throws -> URL {
    guard var parts = URLComponents(url: base, resolvingAgainstBaseURL: false),
      let path = URLComponents(string: request.path)
    else { throw TransportError.hostSilent }
    parts.percentEncodedPath = path.percentEncodedPath
    parts.percentEncodedQuery = path.percentEncodedQuery
    if let scheme { parts.scheme = scheme }
    guard let url = parts.url else { throw TransportError.hostSilent }
    return url
  }

  public func send(_ request: WireRequest) async throws -> WireAnswer {
    var outgoing = URLRequest(url: try url(request))
    outgoing.httpMethod = request.method
    outgoing.allHTTPHeaderFields = request.headers
    if !request.body.isEmpty { outgoing.httpBody = request.body }
    do {
      let (body, response) =
        if let limit = request.largestAnswer {
          try await Collector(limit: limit).load(outgoing, in: session)
        } else {
          try await session.data(for: outgoing)
        }
      return try WireAnswer(response, body)
    } catch let error as URLError {
      throw Self.reason(error)
    }
  }

  public func upload(
    _ request: WireRequest, _ file: Store.OwnFile, name: String, nonce: String,
    share: @escaping @Sendable (Double) -> Void
  ) async throws -> (answer: WireAnswer, nonce: String) {
    var outgoing = URLRequest(url: try url(request))
    outgoing.httpMethod = request.method
    outgoing.allHTTPHeaderFields = request.headers
    return try await carrier.carry(outgoing, file, name: name, nonce: nonce, share: share)
  }

  public func endUpload(_ name: String) async { await carrier.end(name) }

  public func open(_ request: WireRequest) async throws -> any Socket {
    var outgoing = URLRequest(url: try url(request, scheme: base.scheme == "http" ? "ws" : "wss"))
    outgoing.allHTTPHeaderFields = request.headers
    let task = session.webSocketTask(with: outgoing)
    task.maximumMessageSize = 8 * 1024 * 1024
    task.resume()
    return URLSessionSocket(task: task)
  }

  static func reason(_ error: URLError) -> any Error {
    switch error.code {
    case .cancelled: CancellationError()
    case .notConnectedToInternet, .internationalRoamingOff, .dataNotAllowed:
      TransportError.noInternet
    default: TransportError.hostSilent
    }
  }
}

/// Follows the network of this device.
private final class PathWatch: Sendable {
  private struct State {
    var path = PathState.open
    var isCostly = false
    /// Which interfaces lead out. The system often repeats what it said.
    var way: String?
    var watchers: [UUID: AsyncStream<PathState>.Continuation] = [:]
  }

  private let monitor = NWPathMonitor()
  private let state = Mutex(State())

  init() {
    monitor.pathUpdateHandler = { [weak self] in self?.take($0) }
    monitor.start(queue: DispatchQueue(label: "path"))
  }

  deinit { monitor.cancel() }

  var path: PathState { state.withLock { $0.path } }
  var isCostly: Bool { state.withLock { $0.isCostly } }

  var changes: AsyncStream<PathState> {
    let (stream, continuation) = AsyncStream.makeStream(
      of: PathState.self, bufferingPolicy: .bufferingNewest(1))
    let id = UUID()
    state.withLock { $0.watchers[id] = continuation }
    continuation.onTermination = { [weak self] _ in
      self?.state.withLock { _ = $0.watchers.removeValue(forKey: id) }
    }
    return stream
  }

  private func take(_ path: NWPath) {
    let next: PathState = path.status == .satisfied ? .open : .noInternet
    let way = "\(next) \(path.availableInterfaces.map(\.name))"
    let watchers = state.withLock { state in
      // The first word is the present state and no change.
      let isNew = state.way != nil && state.way != way
      (state.path, state.way) = (next, way)
      state.isCostly = path.isExpensive || path.isConstrained
      return isNew ? Array(state.watchers.values) : []
    }
    for watcher in watchers { watcher.yield(next) }
  }
}

/// A signed request is for one address and never follows another.
public class NoRedirects: NSObject, URLSessionTaskDelegate, @unchecked Sendable {
  public func urlSession(
    _ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection: HTTPURLResponse,
    newRequest: URLRequest
  ) async -> URLRequest? { nil }
}

/// Loads one answer and stops as soon as that is larger than it may be: by what its head says, or by what came.
private final class Collector: NoRedirects, URLSessionDataDelegate, @unchecked Sendable {
  private struct State {
    var body = Data()
    var tooLarge: AnswerTooLarge?
    var done: CheckedContinuation<(Data, URLResponse), any Error>?
  }

  private let limit: Int
  private let state = Mutex(State())

  init(limit: Int) { self.limit = limit }

  func load(_ request: URLRequest, in session: URLSession) async throws -> (Data, URLResponse) {
    let task = session.dataTask(with: request)
    task.delegate = self
    return try await withTaskCancellationHandler {
      try await withCheckedThrowingContinuation { continuation in
        state.withLock { $0.done = continuation }
        task.resume()
      }
    } onCancel: {
      task.cancel()
    }
  }

  func urlSession(
    _ session: URLSession, dataTask: URLSessionDataTask, didReceive response: URLResponse
  ) async -> URLSession.ResponseDisposition {
    allows(Int(response.expectedContentLength)) ? .allow : .cancel
  }

  func urlSession(_ session: URLSession, dataTask: URLSessionDataTask, didReceive data: Data) {
    let size = state.withLock {
      $0.body.append(data)
      return $0.body.count
    }
    if !allows(size) { dataTask.cancel() }
  }

  private func allows(_ size: Int) -> Bool {
    if size > limit { state.withLock { $0.tooLarge = AnswerTooLarge(size: size) } }
    return size <= limit
  }

  func urlSession(
    _ session: URLSession, task: URLSessionTask, didCompleteWithError error: (any Error)?
  ) {
    let end = state.withLock {
      defer { $0.done = nil }
      return $0
    }
    if let why = end.tooLarge ?? error {
      end.done?.resume(throwing: why)
    } else if let response = task.response {
      end.done?.resume(returning: (end.body, response))
    } else {
      end.done?.resume(throwing: TransportError.hostSilent)
    }
  }
}

/// A URL session does not always answer a call on a socket that was closed meanwhile. So closing ends every call that
/// still waits, or the engine would believe in a dead stream for good.
private final class URLSessionSocket: Socket {
  private struct Waiting {
    var isClosed = false
    var calls: [UUID: @Sendable (any Error) -> Void] = [:]
  }

  private let task: URLSessionWebSocketTask
  private let waiting = Mutex(Waiting())

  init(task: URLSessionWebSocketTask) { self.task = task }

  func header(_ name: String) -> String? {
    (task.response as? HTTPURLResponse)?.value(forHTTPHeaderField: name)
  }

  func send(_ text: String) async throws {
    try await call { [task] done in
      task.send(.string(text)) { error in done(error.map(Result.failure) ?? .success(())) }
    }
  }

  func receive() async throws -> String {
    try await call { [task] done in
      task.receive { result in
        done(
          result.map {
            switch $0 {
            case .string(let text): text
            case .data(let data): String(decoding: data, as: UTF8.self)
            @unknown default: ""
            }
          })
      }
    }
  }

  func close() {
    task.cancel(with: .goingAway, reason: nil)
    let calls = waiting.withLock {
      defer { $0.calls = [:] }
      $0.isClosed = true
      return $0.calls.values
    }
    for end in calls { end(TransportError.hostSilent) }
  }

  private func call<T: Sendable>(
    _ start: (@escaping @Sendable (Result<T, any Error>) -> Void) -> Void
  ) async throws -> T {
    let id = UUID()
    return try await withCheckedThrowingContinuation { continuation in
      let isOpen = waiting.withLock {
        if !$0.isClosed { $0.calls[id] = { continuation.resume(throwing: $0) } }
        return !$0.isClosed
      }
      guard isOpen else { return continuation.resume(throwing: TransportError.hostSilent) }
      start { [self] result in
        // Whoever takes the entry out is the one that answers.
        guard waiting.withLock({ $0.calls.removeValue(forKey: id) }) != nil else { return }
        continuation.resume(with: result.mapError(reason))
      }
    }
  }

  private func reason(_ error: any Error) -> any Error {
    if task.closeCode != .invalid { return TransportError.closed(task.closeCode.rawValue) }
    return (error as? URLError).map(URLSessionTransport.reason) ?? TransportError.hostSilent
  }
}

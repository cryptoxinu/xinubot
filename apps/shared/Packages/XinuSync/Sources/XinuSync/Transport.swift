import Foundation
import Network
import Synchronization
import XinuStore
import XinuVerify

public struct WireRequest: Sendable {
  public let method: String
  /// With query, without host.
  public let path: String
  public var headers: [String: String]
  public let body: WireBody
  /// Of a larger answer nothing but its head is loaded, and the call throws `AnswerTooLarge`. Nil takes any.
  public var largestAnswer: Int?
  /// Hears how many bytes of the body have left, each time some have. Only a way that sends piece by piece tells it.
  public var sent: (@Sendable (Int) -> Void)?

  public init(method: String, path: String, headers: [String: String], body: WireBody) {
    self.method = method
    self.path = path
    self.headers = headers
    self.body = body
  }

  public init(method: String, path: String, headers: [String: String], body: Data) {
    self.init(method: method, path: path, headers: headers, body: .data(body))
  }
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
  /// Tells the connection that carried this greeting which key signed the fresh challenge.
  public var onVerifiedGreeting: (@Sendable (String) -> Void)?

  public init(status: Int, headers: [String: String], body: Data) {
    self.status = status
    self.headers = headers
    self.body = body
  }

  public var isGood: Bool { (200..<300).contains(status) }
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
  /// The network has a page on which its guests sign in first.
  case signInPage
  /// There is internet, and no way to the host answers.
  case unreachable
  /// The way answers, and the host does not.
  case hostSilent
  /// The host has this device's key no longer on its list. The daemon's own signed word comes with it when it was
  /// revoked, and only that wipes anything.
  case notListed(word: String?)
  case closed(Int)
}

public protocol Socket: Sendable {
  /// A header of the answer that opened it. There is one from the first frame on.
  func header(_ name: String) -> String?
  func send(_ text: String) async throws
  func receive() async throws -> String
  /// The same where a message can be bytes, as a picture is.
  func next() async throws -> SocketMessage
  func close()
}

public enum SocketMessage: Sendable, Equatable {
  case text(String)
  case bytes(Data)
}

extension Socket {
  /// For one that has only text.
  public func next() async throws -> SocketMessage { .text(try await receive()) }
}

public enum PathState: Sendable, Equatable {
  case noInternet
  /// The network has a page on which its guests sign in first.
  case signInPage
  /// There is internet, and no way to the host.
  case unreachable
  case open
}

/// What the system says about the network of this device.
public protocol NetworkReport: Sendable {
  var path: PathState { get }
  /// Whether each byte costs the owner something, as over mobile data.
  var isCostly: Bool { get }
  /// A value each time the way out becomes another one, also when its state stays the same.
  var changes: AsyncStream<PathState> { get }
}

/// Makes the way to a host. The secret is the key by which the link knows this side; a host with a name needs none. Nil
/// for a place that this app has no way to.
public typealias Ways = @Sendable (HostPlace, _ linkSecret: Data?) -> (any Transport)?

/// The way to one host, and the only door to the network in the app. Whatever leads there is hidden behind it. Tests put
/// a fake daemon in its place.
public protocol Transport: Sendable {
  var path: PathState { get }
  /// A value each time the way becomes another one, as from Wi-Fi to cellular, also when its state stays the same.
  var pathChanges: AsyncStream<PathState> { get }
  /// Whether each byte costs the owner something, as over mobile data.
  var isCostly: Bool { get }
  /// Whether the system goes on with uploads while the app is away.
  var carriesOn: Bool { get }
  func send(_ request: WireRequest) async throws -> WireAnswer
  /// As `send`, but the body of a good answer goes to the file piece by piece, and the answer comes without it.
  func fetch(_ request: WireRequest, to file: BodyFile) async throws -> WireAnswer
  func open(_ request: WireRequest) async throws -> any Socket
  /// Sends a file as the body and tells how far it is. The answer comes with the nonce of the request it belongs to: a
  /// transfer that the system went on with while the app was away was signed before.
  func upload(
    _ request: WireRequest, _ file: Store.OwnFile, name: String, nonce: String,
    share: @escaping @Sendable (Double) -> Void
  ) async throws -> (answer: WireAnswer, nonce: String)
  /// Nothing needs the transfers of this name any more, nor those of its parts (`name-3`), nor what became of them.
  func endUpload(_ name: String) async
  /// The app is in front again. What was open before may be dead without a word.
  func woke()
  /// The app is not in front any more, and nothing is asked over it until `woke`.
  func rested()
  /// Nobody uses it any more.
  func close()
}

extension Transport {
  public var isCostly: Bool { false }
  public var carriesOn: Bool { false }
  public func woke() {}
  public func rested() {}
  public func close() {}
  public func endUpload(_ name: String) async {}

  /// For a way that the system cannot go on with while the app is away. How far a file is says a way that sends it piece
  /// by piece; any other says only that it is up.
  public func upload(
    _ request: WireRequest, _ file: Store.OwnFile, name: String, nonce: String,
    share: @escaping @Sendable (Double) -> Void
  ) async throws -> (answer: WireAnswer, nonce: String) {
    var request = WireRequest(
      method: request.method, path: request.path, headers: request.headers,
      body: try WireBody(file))
    let count = Double(max(request.body.count, 1))
    request.sent = { share(Double($0) / count) }
    let answer = try await send(request)
    share(1)
    return (answer, nonce)
  }
  public func fetch(_ request: WireRequest, to file: BodyFile) async throws -> WireAnswer {
    try await sendAndKeep(request, file)
  }

  /// For a way that has the answer in memory anyhow.
  func sendAndKeep(_ request: WireRequest, _ file: BodyFile) async throws -> WireAnswer {
    let answer = try await send(request)
    guard answer.isGood else { return answer }
    file.begins(answer.status)
    try file.write(answer.body)
    return WireAnswer(status: answer.status, headers: answer.headers, body: Data())
  }
}

/// For a pairing that this app has no way for, or whose link key cannot be read. What is here can be read, and only
/// pairing again leads to the host.
struct NoWay: Transport {
  let path = PathState.open
  var pathChanges: AsyncStream<PathState> { AsyncStream { $0.finish() } }
  func send(_ request: WireRequest) async throws -> WireAnswer {
    throw TransportError.notListed(word: nil)
  }
  func open(_ request: WireRequest) async throws -> any Socket {
    throw TransportError.notListed(word: nil)
  }
}

/// Plain HTTPS to the address in the code.
public struct URLSessionTransport: Transport {
  private let base: URL
  private let session: URLSession
  private let carrier: UploadCarrier
  private let watch = NetworkWatch()

  public var path: PathState { watch.path }
  public var pathChanges: AsyncStream<PathState> { watch.changes }
  public var isCostly: Bool { watch.isCostly }
  public var carriesOn: Bool { carrier.carriesOn }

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
    // All that may be loaded at once has one, and what the owner does needs some beside it.
    configuration.httpMaximumConnectionsPerHost = Transfers.Room.system.all + 4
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

  private func outgoing(_ request: WireRequest) throws -> URLRequest {
    var outgoing = URLRequest(url: try url(request))
    outgoing.httpMethod = request.method
    outgoing.allHTTPHeaderFields = request.headers
    return outgoing
  }

  public func send(_ request: WireRequest) async throws -> WireAnswer {
    var outgoing = try outgoing(request)
    do {
      let (body, response): (Data, URLResponse)
      switch request.body {
      case .file(let url, _):
        (body, response) = try await session.upload(for: outgoing, fromFile: url)
      // This way takes no stream, and an opened copy may not lie on the disk.
      case .slice, .sealed:
        (body, response) = try await session.upload(for: outgoing, from: request.body.bytes())
      case .data(let data):
        if !data.isEmpty { outgoing.httpBody = data }
        if let limit = request.largestAnswer {
          (body, response) = try await Collector(limit: limit).load(outgoing, in: session)
        } else {
          (body, response) = try await session.data(for: outgoing)
        }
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
    try await carrier.carry(outgoing(request), file, name: name, nonce: nonce, share: share)
  }

  public func endUpload(_ name: String) async { await carrier.end(name) }

  public func fetch(_ request: WireRequest, to file: BodyFile) async throws -> WireAnswer {
    // A download says its size too late to stop it. What may not be large can be in memory.
    // The system would keep a download in a file of its own, in the clear.
    if request.largestAnswer != nil || file.isSealed { return try await sendAndKeep(request, file) }
    do {
      let (place, response) = try await session.download(for: outgoing(request))
      defer { try? FileManager.default.removeItem(at: place) }
      let answer = try WireAnswer(response, Data())
      guard answer.isGood else { return try WireAnswer(response, Data(contentsOf: place)) }
      file.begins(answer.status)
      let size = try place.resourceValues(forKeys: [.fileSizeKey]).fileSize ?? 0
      try await WireBody.file(place, size: size).pieces(of: 64 * 1024) { try file.write($0) }
      return answer
    } catch let error as URLError {
      throw Self.reason(error)
    }
  }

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
public final class NetworkWatch: NetworkReport {
  private struct State {
    var path = PathState.open
    var isCostly = false
    /// Which interfaces lead out. The system often repeats what it said.
    var way: String?
    var watchers: [UUID: AsyncStream<PathState>.Continuation] = [:]
  }

  private let monitor = NWPathMonitor()
  private let state = Mutex(State())

  public init() {
    monitor.pathUpdateHandler = { [weak self] in self?.take($0) }
    monitor.start(queue: DispatchQueue(label: "path"))
  }

  deinit { monitor.cancel() }

  public var path: PathState { state.withLock { $0.path } }
  public var isCostly: Bool { state.withLock { $0.isCostly } }

  public var changes: AsyncStream<PathState> {
    let (stream, continuation) = AsyncStream.makeStream(
      of: PathState.self, bufferingPolicy: .bufferingNewest(1))
    let id = UUID()
    state.withLock { $0.watchers[id] = continuation }
    continuation.onTermination = { [weak self] _ in
      self?.state.withLock { _ = $0.watchers.removeValue(forKey: id) }
    }
    return stream
  }

  /// A network that is there and first wants something of its guest is the one with a page.
  static func state(_ status: NWPath.Status) -> PathState {
    switch status {
    case .satisfied: .open
    case .requiresConnection: .signInPage
    case .unsatisfied: .noInternet
    @unknown default: .noInternet
    }
  }

  private func take(_ path: NWPath) {
    let next = Self.state(path.status)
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
    switch try await next() {
    case .text(let text): text
    case .bytes(let data): String(decoding: data, as: UTF8.self)
    }
  }

  func next() async throws -> SocketMessage {
    try await call { [task] done in
      task.receive { result in
        done(
          result.map {
            switch $0 {
            case .string(let text): .text(text)
            case .data(let data): .bytes(data)
            @unknown default: .text("")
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

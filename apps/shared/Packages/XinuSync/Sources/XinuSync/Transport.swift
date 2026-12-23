import Foundation
import Synchronization

public struct WireRequest: Sendable {
  public let method: String
  /// With query, without host.
  public let path: String
  public var headers: [String: String]
  public let body: Data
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

public enum TransportError: Error, Equatable {
  /// The name of the host is unknown here, or there is no network at all.
  case offNetwork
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

/// The way to one host. Tests put a fake daemon in its place.
public protocol Transport: Sendable {
  func send(_ request: WireRequest) async throws -> WireAnswer
  func open(_ request: WireRequest) async throws -> any Socket
}

public struct URLSessionTransport: Transport {
  private let base: URL
  private let session: URLSession

  public init?(host: String) {
    var scheme = "https"
    #if DEBUG
      // The scripted server of the tests speaks plain HTTP on this machine.
      if host.hasPrefix("127.0.0.1:") { scheme = "http" }
    #endif
    guard let base = URL(string: "\(scheme)://\(host)") else { return nil }
    self.base = base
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
      let (body, response) = try await session.data(for: outgoing)
      guard let response = response as? HTTPURLResponse else { throw TransportError.hostSilent }
      var headers: [String: String] = [:]
      for (name, value) in response.allHeaderFields {
        if let name = name as? String, let value = value as? String {
          headers[name.lowercased()] = value
        }
      }
      return WireAnswer(status: response.statusCode, headers: headers, body: body)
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
    case .notConnectedToInternet, .cannotFindHost, .dnsLookupFailed, .internationalRoamingOff,
      .dataNotAllowed:
      TransportError.offNetwork
    default: TransportError.hostSilent
    }
  }
}

/// A signed request is for one address and never follows another.
private final class NoRedirects: NSObject, URLSessionTaskDelegate {
  func urlSession(
    _ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection: HTTPURLResponse,
    newRequest: URLRequest
  ) async -> URLRequest? { nil }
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

import Foundation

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

private struct URLSessionSocket: Socket {
  let task: URLSessionWebSocketTask

  func send(_ text: String) async throws { try await mapped { try await task.send(.string(text)) } }

  func receive() async throws -> String {
    try await mapped {
      switch try await task.receive() {
      case .string(let text): text
      case .data(let data): String(decoding: data, as: UTF8.self)
      @unknown default: ""
      }
    }
  }

  func close() { task.cancel(with: .goingAway, reason: nil) }

  private func mapped<T>(_ work: () async throws -> T) async throws -> T {
    do { return try await work() } catch let error as URLError {
      throw URLSessionTransport.reason(error)
    } catch {
      throw TransportError.closed(task.closeCode.rawValue)
    }
  }
}

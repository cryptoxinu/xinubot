import Foundation
import XinuProtocol
import XinuSigning

/// Reaches our relay over plain HTTPS. Nil when it did not answer.
public protocol RelayTeller: Sendable {
  func tell(_ request: RelayList.Request) async -> RelayList.Answer?
}

/// The signed list by which our relay knows who may use it besides the host, and the figures of its month (R-356).
public struct RelayList: Encodable, Sendable {
  public struct Used: Encodable, Sendable, Equatable {
    var month: String
    var bytes: Int
  }
  public struct Request: Sendable {
    public var url: URL
    public var host: LinkKey
    public var signature: String
    public var body: Data
  }
  public enum Answer: Sendable, Equatable {
    case taken(LinkMonth)
    /// It does not know this host.
    case refused
    /// The clocks are apart.
    case untimely
  }

  static let prefix = Data("XINU1RELAYKEYS\n".utf8)
  /// The relay takes no more.
  static let most = 64
  static let mostRemoved = 32

  let v = 1
  let kind = "relay_keys"
  /// So that no other relay can pass it on.
  let relay: String
  let at: Int
  let keys: [LinkKey]
  /// Devices that were removed and may still come to hear of it, for a few KB a day (R-585). A relay from before that
  /// passes over this.
  var removed: [LinkKey]?
  /// What it said last. One that was restarted has forgotten it.
  let used: Used?

  func signed(by secret: Data) -> Request? {
    let coder = JSONEncoder()
    coder.outputFormatting = .withoutEscapingSlashes
    guard let url = URL(string: relay + "keys"), let host = LinkKeys.publicKey(of: secret),
      let body = try? coder.encode(self),
      let signature = LinkKeys.sign(Self.prefix + body, with: secret)
    else { return nil }
    return Request(url: url, host: host, signature: signature.base64EncodedString(), body: body)
  }
}

/// It keeps nothing, follows no other address, and reads no more than an answer can be.
public final class HttpsTeller: NSObject, RelayTeller, URLSessionTaskDelegate, Sendable {
  private static let longest = 4096
  private let session: URLSession

  public override init() {
    let configuration = URLSessionConfiguration.ephemeral
    configuration.urlCache = nil
    configuration.httpCookieStorage = nil
    configuration.urlCredentialStorage = nil
    configuration.timeoutIntervalForRequest = 10
    configuration.timeoutIntervalForResource = 15
    session = URLSession(configuration: configuration)
  }

  public func urlSession(
    _ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection: HTTPURLResponse,
    newRequest: URLRequest
  ) async -> URLRequest? { nil }

  public func tell(_ request: RelayList.Request) async -> RelayList.Answer? {
    var outgoing = URLRequest(url: request.url)
    outgoing.httpMethod = "POST"
    outgoing.httpBody = request.body
    outgoing.setValue(request.host, forHTTPHeaderField: "x-xinu-host")
    outgoing.setValue(request.signature, forHTTPHeaderField: "x-xinu-signature")
    outgoing.setValue("application/json", forHTTPHeaderField: "content-type")
    guard let (pieces, response) = try? await session.bytes(for: outgoing, delegate: self),
      let status = (response as? HTTPURLResponse)?.statusCode
    else { return nil }
    if status == 403 { return .refused }
    if status == 409 { return .untimely }
    guard status == 200 else { return nil }
    var body = Data()
    do {
      for try await byte in pieces {
        body.append(byte)
        guard body.count <= Self.longest else { return nil }
      }
    } catch { return nil }
    return (try? JSONDecoder().decode(LinkMonth.self, from: body)).map { .taken($0) }
  }
}

import Foundation

/// One credential for this installation. It goes to GitHub alone, never to the phone or the relay.
public struct UpdateReader: Sendable {
  private let repository: String
  private let run: RunFolder
  public init(source: String, run: RunFolder) {
    repository = source + "-updates"
    self.run = run
  }
  enum Failure: Error { case invalid, refused }
  private struct Repository: Decodable {
    let `private`: Bool
    let fork: Bool
    let fullName: String
  }
  private struct Index: Decodable {
    let lists: [String: String]
    let withdrawn: [String]
  }
  private final class Direct: NSObject, URLSessionTaskDelegate {
    func urlSession(
      _ session: URLSession, task: URLSessionTask,
      willPerformHTTPRedirection response: HTTPURLResponse, newRequest request: URLRequest
    ) async -> URLRequest? { nil }
  }
  public func connect(_ token: String) async throws {
    let settings = URLSessionConfiguration.ephemeral
    settings.httpCookieStorage = nil
    settings.urlCredentialStorage = nil
    settings.urlCache = nil
    let session = URLSession(configuration: settings, delegate: Direct(), delegateQueue: nil)
    defer { session.invalidateAndCancel() }
    try await connect(token) { request in
      let (bytes, answer) = try await session.bytes(for: request)
      guard (answer as? HTTPURLResponse)?.statusCode == 200 else { throw Failure.refused }
      var body = Data()
      for try await byte in bytes {
        guard body.count < 1_048_576 else { throw Failure.invalid }
        body.append(byte)
      }
      return body
    }
  }

  func connect(_ token: String, read: @Sendable (URLRequest) async throws -> Data) async throws {
    guard repository.wholeMatch(of: /[\w-][\w.-]{0,99}\/[\w-][\w.-]{0,99}/) != nil,
      token.wholeMatch(of: /github_pat_[a-zA-Z0-9_]{5,501}/) != nil
    else { throw Failure.invalid }
    func request(_ suffix: String) throws -> URLRequest {
      guard let url = URL(string: "https://api.github.com/repos/\(repository)\(suffix)") else {
        throw Failure.invalid
      }
      var request = URLRequest(
        url: url, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 30)
      request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
      request.setValue(
        suffix.isEmpty ? "application/vnd.github+json" : "application/vnd.github.raw+json",
        forHTTPHeaderField: "Accept")
      return request
    }
    let repo = try await read(request(""))
    let decoder = JSONDecoder()
    decoder.keyDecodingStrategy = .convertFromSnakeCase
    let details = try decoder.decode(Repository.self, from: repo)
    guard details.private, !details.fork, details.fullName.lowercased() == repository.lowercased()
    else { throw Failure.refused }
    let index = try await read(request("/contents/index.json?ref=main"))
    _ = try JSONDecoder().decode(Index.self, from: index)
    try Task.checkCancellation()
    try run.replaceReader(with: token)
  }

  public func disconnect() throws { try run.replaceReader(with: nil) }

  public static func warning(until: Date, now: Date = .now) -> String? {
    let days = until.timeIntervalSince(now) / 86400
    if days > 7 { return nil }
    let when = days <= 0 ? "has expired" : "expires soon"
    return "Access to private updates \(when). In Xinu Host, open Setup and renew Private Updates."
  }
}

import Foundation

/// What the operator sends to the person whose bot it will be (R-255). It holds no secret and pairs nothing by itself.
public struct Invitation: Codable, Sendable, Equatable {
  public struct Link: Codable, Sendable, Equatable {
    /// The public link key of the installation: the only one that the app accepts.
    public var id: String
    public var relays: [Relay]
  }
  public struct Relay: Codable, Sendable, Equatable {
    /// `own` or `free`.
    public var kind: String
    public var url: String
  }
  public var v = 1
  public var link: Link
  public var daemonKeyHash: String
  public var hosted = true
  public var operatorName: String
  public var generation: Int

  init(link: Link, daemonKeyHash: String, operatorName: String, generation: Int) {
    self.link = link
    self.daemonKeyHash = daemonKeyHash
    self.operatorName = operatorName
    self.generation = generation
  }

  /// The address that opens the app, with the invitation as base64url.
  func text() throws -> String {
    let body = try json(self).dropLast().base64EncodedString()
      .replacingOccurrences(of: "+", with: "-").replacingOccurrences(of: "/", with: "_")
      .replacingOccurrences(of: "=", with: "")
    return "xinubot://join/\(body)"
  }

  /// The relays that the operator's setup names. Without the file the app takes those it knows.
  static func relays(_ paths: HostPaths) -> [Relay] {
    guard let bytes = FileManager.default.contents(atPath: "\(paths.root)/relays.json"),
      let all = try? JSONDecoder().decode([Relay].self, from: bytes)
    else { return [] }
    return Array(
      all.filter {
        ["own", "free"].contains($0.kind) && $0.url.hasPrefix("https://")
          && $0.url.utf8.count <= 256
      }.prefix(4))
  }
}

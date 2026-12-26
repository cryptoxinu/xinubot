import Foundation

/// What opens the daemon's proxy for one start of the guest. It comes in a message, never as an argument, and never goes
/// into the guest.
public struct ProxyCredential: Codable, Equatable, Sendable, CustomStringConvertible {
  public var port: UInt16
  public var username: String
  public var password: String

  public init(port: UInt16, username: String, password: String) {
    self.port = port
    self.username = username
    self.password = password
  }

  /// So that no log and no error ever holds it.
  public var description: String { "the credential of this start" }

  var authorization: String {
    "Basic " + Data("\(username):\(password)".utf8).base64EncodedString()
  }
}

/// The first lines of a request of the guest to the proxy.
enum ProxyHead {
  static let end = Data("\r\n\r\n".utf8)
  /// More than any browser sends.
  static let most = 64 * 1024

  /// These the relay says itself, or they are about the connection between the guest and the relay only.
  private static let ours: Set<String> = ["proxy-authorization", "proxy-connection", "connection"]

  /// The same lines with the credential, or nil for what is no request. A connection carries one request, because the
  /// credential stands only in its first lines.
  static func authorised(_ head: Data, by credential: ProxyCredential) -> Data? {
    guard head.count <= most, head.suffix(end.count) == end,
      let text = String(data: head.dropLast(end.count), encoding: .isoLatin1)
    else { return nil }
    let lines = text.components(separatedBy: "\r\n")
    // A lone line end inside a line would let the guest write a line that this does not see.
    guard !lines.contains(where: { $0.unicodeScalars.contains(where: isControl) }) else {
      return nil
    }
    let request = lines[0].split(separator: " ", omittingEmptySubsequences: false)
    guard request.count == 3, !request[0].isEmpty, !request[1].isEmpty,
      request[2] == "HTTP/1.1" || request[2] == "HTTP/1.0"
    else { return nil }
    var kept = [lines[0]]
    for line in lines.dropFirst() {
      guard let colon = line.firstIndex(of: ":"), colon != line.startIndex else { return nil }
      let name = line[..<colon]
      guard !name.contains(where: { $0 == " " || $0 == "\t" }) else { return nil }
      if !ours.contains(name.lowercased()) { kept.append(line) }
    }
    kept.append("Proxy-Authorization: \(credential.authorization)")
    if request[0] != "CONNECT" { kept.append("Connection: close") }
    return (kept.joined(separator: "\r\n") + "\r\n\r\n").data(using: .isoLatin1)
  }

  private static func isControl(_ one: Unicode.Scalar) -> Bool {
    (one.value < 0x20 && one != "\t") || one.value == 0x7F
  }
}

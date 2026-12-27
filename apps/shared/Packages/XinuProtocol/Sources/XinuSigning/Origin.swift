import Foundation

/// One rule for the address of a site or a service, for Xinu Host and the apps. `origin.ts` has the same, and both are
/// held to `vectors/origins-v1.json`. What a browser compares with is written in one way only: lower case, foreign
/// letters as `xn--`, no usual port, nothing behind the host.
public enum Origin {
  /// Why something typed is no address that can be kept: it is none, or it is an open one on the internet.
  public enum Fault: String, Error {
    case noSite = "no_site"
    case notProtected = "not_protected"
  }

  /// Nil when `origin` is written as every part here writes one.
  public static func fault(_ origin: String) -> Fault? {
    guard let parts = origin.wholeMatch(of: #/(https?)://([^/:?\#@]+)(?::([1-9][0-9]{0,4}))?/#)
    else { return .noSite }
    let (scheme, host) = (parts.1, String(parts.2))
    guard hostFits(host) else { return .noSite }
    if let port = parts.3.flatMap({ Int($0) }) {
      guard port <= 65_535, port != (scheme == "https" ? 443 : 80) else { return .noSite }
    }
    return scheme == "http" && !isAtHome(host) ? .notProtected : nil
  }

  /// The address as the owner types it, in the one way it is kept: `Shop.example/basket` is `https://shop.example`.
  public static func of(_ typed: String) -> Result<String, Fault> {
    let text = typed.trimmingCharacters(in: .whitespacesAndNewlines)
    let hasScheme = text.prefixMatch(of: #/[A-Za-z][A-Za-z0-9+.\-]*:///#) != nil
    guard !text.contains(where: { $0.isWhitespace || $0 == "\\" }),
      let url = URLComponents(string: hasScheme ? text : "https://" + text),
      let scheme = url.scheme?.lowercased(), url.user == nil, url.password == nil,
      let host = url.encodedHost?.lowercased()
    else { return .failure(.noSite) }
    let port = url.port.flatMap { $0 == (scheme == "https" ? 443 : 80) ? nil : ":\($0)" } ?? ""
    let origin = "\(scheme)://\(host)\(port)"
    return fault(origin).map { .failure($0) } ?? .success(origin)
  }

  private static func hostFits(_ host: String) -> Bool {
    let labels = host.split(separator: ".", omittingEmptySubsequences: false)
    guard labels.count >= 2, host.utf8.count <= 253,
      labels.allSatisfy({
        $0.wholeMatch(of: #/[a-z0-9_\-]{1,63}/#) != nil && !$0.hasPrefix("-") && !$0.hasSuffix("-")
      })
    else { return false }
    // What ends in a number is an address of four numbers or nothing.
    return !labels[labels.count - 1].allSatisfy(\.isNumber) || four(host) != nil
  }

  private static func four(_ host: String) -> [Int]? {
    let parts = host.split(separator: ".", omittingEmptySubsequences: false)
    let numbers = parts.compactMap { part in Int(part).flatMap { "\($0)" == part ? $0 : nil } }
    return parts.count == 4 && numbers.count == 4 && numbers.allSatisfy({ $0 <= 255 })
      ? numbers : nil
  }

  /// Names and addresses that only a home network gives out. Nobody else can answer for them, so `http` is taken there.
  private static func isAtHome(_ host: String) -> Bool {
    if let n = four(host) {
      return n[0] == 10 || (n[0], n[1]) == (192, 168) || (n[0] == 172 && (16...31).contains(n[1]))
    }
    return [".local", ".lan", ".home.arpa"].contains(where: host.hasSuffix)
  }
}

import Foundation
import XinuProtocol

/// Where the daemon listens, and the name under which the owner's private network leads there.
public struct HostAddress: Sendable, Equatable {
  public static let usualPort = 47615

  public enum Route: Sendable, Equatable {
    /// The name, with a port when it is not the usual one of the web.
    case published(String)
    /// Typed by the owner, as the client runs under another account and tells us nothing.
    case entered(String)
    case notPublished, notKnown
  }
  public var port: Int
  public var route: Route
  /// The port of the private network that is still free. One Mac has one such client, whoever uses it.
  var webPort = 443

  public init(port: Int = usualPort, route: Route = .notKnown) {
    self.port = port
    self.route = route
  }

  public var name: String? {
    switch route {
    case .published(let name), .entered(let name): name
    case .notPublished, .notKnown: nil
    }
  }

  /// What the owner runs once. The app shows it and never runs it.
  public var command: String {
    // Without the port named, the client would replace what another program or account published there.
    let own = webPort == 443 ? "" : "--https=\(webPort) "
    return "\(Posture.network) serve --bg \(own)\(port)"
  }

  /// A full name, with a port when it is not the usual one of the web.
  public static func isName(_ text: String) -> Bool {
    text.wholeMatch(of: /[A-Za-z0-9][A-Za-z0-9-]*(\.[A-Za-z0-9-]+)+(:[0-9]{1,5})?/) != nil
  }

  /// `status` is what the private-network client says of its published ports.
  static func read(_ status: CommandResult?, port: Int, entered: String? = nil) -> Self {
    guard let status, status.status == 0,
      case .object(let fields)? = try? JSONDecoder().decode(
        JSONValue.self, from: Data(status.output.utf8))
    else {
      let name = entered.flatMap { isName($0) ? $0 : nil }
      return Self(port: port, route: name.map(Route.entered) ?? .notKnown)
    }
    guard case .object(let sites)? = fields["Web"] else {
      return Self(port: port, route: .notPublished)
    }
    let ours = ["http://127.0.0.1:\(port)", "http://localhost:\(port)"]
    let name = sites.keys.sorted().first { site in
      guard case .object(let site)? = sites[site], case .object(let paths)? = site["Handlers"],
        case .object(let root)? = paths["/"], let target = root["Proxy"]?.text
      else { return false }
      return ours.contains(target)
    }
    guard let name, name.wholeMatch(of: /[A-Za-z0-9.-]+:[0-9]{1,5}/) != nil else {
      var address = Self(port: port, route: .notPublished)
      let used = Set(sites.keys.compactMap { $0.split(separator: ":").last.flatMap { Int($0) } })
      address.webPort = [443, 8443, 10000].first { !used.contains($0) } ?? 443
      return address
    }
    let isUsual = name.hasSuffix(":443")
    return Self(port: port, route: .published(isUsual ? String(name.dropLast(4)) : name))
  }
}

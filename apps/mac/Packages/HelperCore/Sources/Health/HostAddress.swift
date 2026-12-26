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
  /// The private network opens this address to the whole internet.
  var isPublic = false
  /// Another program has our port number there. One Mac has one such client, whoever uses it.
  var isTaken = false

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

  /// What the owner runs once. The app shows it and never runs it. Nil when it would replace what another program has.
  /// The port has the number of the daemon's own, and not the client's usual one: 443, 8443 and 10000 are the three that
  /// it can open to the whole internet, for whichever program of this Mac.
  public var command: String? {
    isTaken ? nil : "\(Posture.network) serve --bg --https=\(port) \(port)"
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
    let sites = fields.object("Web")
    let ours = ["http://127.0.0.1:\(port)", "http://localhost:\(port)"]
    let name = sites.keys.sorted().first { site in
      guard case .object(let site)? = sites[site], case .object(let paths)? = site["Handlers"],
        case .object(let root)? = paths["/"], let target = root["Proxy"]?.text
      else { return false }
      return ours.contains(target)
    }
    guard let name, name.wholeMatch(of: /[A-Za-z0-9.-]+:[0-9]{1,5}/) != nil else {
      var address = Self(port: port, route: .notPublished)
      let used = Set(
        (Array(sites.keys) + Array(fields.object("TCP").keys)).compactMap {
          $0.split(separator: ":").last.flatMap { Int($0) }
        })
      address.isTaken = used.contains(port)
      return address
    }
    let isUsual = name.hasSuffix(":443")
    var address = Self(port: port, route: .published(isUsual ? String(name.dropLast(4)) : name))
    address.isPublic = fields.object("AllowFunnel")[name] == .bool(true)
    return address
  }
}

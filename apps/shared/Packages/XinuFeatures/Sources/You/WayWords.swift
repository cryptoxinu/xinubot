import Foundation
import XinuCompat
import XinuProtocol
import XinuSync
import XinuWords

/// What the page "Connection" says: the way in use now, and what became of a change (R-353, R-354).
struct WayWords {
  let way: LinkWay?
  let isLive: Bool
  let choice: LinkChoice

  init(way: LinkWay?, isLive: Bool, choice: LinkChoice) {
    self.way = way
    self.isLive = isLive
    self.choice = choice
  }

  @MainActor init(_ workspace: Workspace, _ view: LinkView) {
    self.init(way: workspace.connection.way, isLive: workspace.link.isLive, choice: view.choice)
  }

  /// How far a relay of one's own is: the title of its page, and the row of this device. It can only be tried from here
  /// once the Mac is on it, for the Mac says whom it lets in.
  static func trial(isOn: Bool, leads: Bool?) -> (title: String, device: String) {
    guard isOn else { return ("Waiting for your Mac", "It is tried once your Mac is there") }
    return switch leads {
    case nil: ("Being tried", "Trying it")
    case true?: ("Both ends have used it", "It gets through")
    case false?: ("Being tried", "It does not get through")
    }
  }

  /// The way in use now. A line that is open and brings no answer is none.
  var title: String {
    guard isLive else { return "Not connected" }
    return switch way {
    case .direct: "Direct"
    case .own: "Through our relay"
    case .free: "Through iroh's free relay"
    case nil, .some(.none): "Connected"
    }
  }

  var line: String {
    guard isLive else { return "It keeps trying. What you write is sent when your Mac is there." }
    return switch way {
    case .direct: "This \(Compat.deviceWord) and your Mac need no relay now."
    case .own, .free: "There is no direct way now, so a relay passes sealed bytes on."
    case nil, .some(.none): "Your Mac answers."
    }
  }

  var card: String { "\(title). \(choice.name)" }

  static func meaning(_ choice: LinkChoice) -> String {
    switch choice {
    case .auto: "The free relay first. When it fails, ours takes over by itself."
    case .own: "Never the free one. When ours is down, you are not connected."
    case .free: "Costs nothing. When it is down, you are not connected."
    case .unknown: "This app is too old to know it."
    }
  }

  /// Why the choice stays as it was, and that nobody was cut off.
  func words(for failure: any Error) -> String {
    switch failure as? Connection.Failure {
    case .noAnswer(let kind):
      return "\(kind == .own ? "Our relay" : "iroh's free relay") does not answer. \(still)"
    case .refused(let why):
      let end = why.hasSuffix(".") ? "" : "."
      return why.prefix(1).uppercased() + why.dropFirst() + end
    case .changedMeanwhile: return "It was changed on another device a moment ago. Look again."
    case .notLive, nil:
      return "Your Mac did not answer. Look again when it is connected."
    }
  }

  private var still: String {
    guard isLive else { return "Nothing was changed." }
    return switch way {
    case .direct: "You are still connected directly."
    case .own: "You are still connected through our relay."
    case .free: "You are still connected through iroh's free relay."
    case nil, .some(.none): "Nothing was changed."
    }
  }

  /// "https://relay.example/" out of what somebody types or pastes. Nil when it is no address of a relay.
  static func address(_ typed: String) -> String? {
    let text = typed.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
    guard !text.isEmpty, !text.contains(where: \.isWhitespace) else { return nil }
    let whole = text.contains("://") ? text : "https://" + text
    guard let parts = URLComponents(string: whole), parts.scheme == "https",
      let host = parts.host, host.contains("."), !host.hasPrefix("."), !host.hasSuffix("."),
      ["", "/"].contains(parts.path), parts.user == nil, parts.password == nil,
      parts.query == nil, parts.fragment == nil
    else { return nil }
    return "https://\(host)\(parts.port.map { ":\($0)" } ?? "")/"
  }

  /// The day of the month on which the bill comes. An empty field is no day, and `nil` is a wrong one.
  static func day(_ typed: String) -> Int?? {
    let text = typed.trimmingCharacters(in: .whitespaces)
    if text.isEmpty { return .some(nil) }
    guard let day = Int(text), (1...31).contains(day) else { return nil }
    return .some(day)
  }
}

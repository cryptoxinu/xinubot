import Foundation
import XinuProtocol

/// Where a notice or an address of this app leads. It only opens something: nothing is answered or signed by it.
public enum AppLink: Hashable, Sendable {
  case thread(ThreadId)
  case card(CardId, in: ThreadId)
  /// A followed task. The card, if any, is looked up only inside the open app.
  case run(RunId, in: ThreadId)
  /// An old activity or one that did not ask for the owner. Only its talk may open.
  case activityThread(ThreadId)
  /// The devices that may use Xinu Bot, for the notice that a new one was let in.
  case device(DeviceId)
  case mac
  case phone
  /// The page of the rooms.
  case rooms
  /// The page of one thing in them.
  case part(PartId)
  /// A computer of a bot, for the notice that it waits to be given back.
  case computer(ComputerId)
  /// A call that runs or is over. It opens the page of it, and puts nobody on the line.
  case call(ActionId)
  /// A bot that somebody shared, to look at first.
  case sharedBot(SharedBotSource)

  public static let scheme = "xinubot"

  public init?(_ url: URL) {
    if let link = SharedBotLink(url) {
      self = .sharedBot(.link(link))
      return
    }
    guard url.scheme == Self.scheme, let place = url.host() else { return nil }
    let parts = url.pathComponents.filter { $0 != "/" }
    if place == "computer" {
      guard parts.count == 1, Self.isComputer(parts[0]) else { return nil }
      self = .computer(parts[0])
      return
    }
    guard parts.allSatisfy(Self.isId) else { return nil }
    switch (place, parts.count) {
    case ("thread", 1): self = .thread(parts[0])
    case ("thread", 3) where parts[1] == "card": self = .card(parts[2], in: parts[0])
    case ("activity", 1):
      guard parts[0].hasPrefix("thr_"), parts[0].count > 4 else { return nil }
      self = .activityThread(parts[0])
      guard url.absoluteString == self.url.absoluteString else { return nil }
    case ("thread", 3) where parts[1] == "run":
      guard parts[0].hasPrefix("thr_"), parts[0].count > 4,
        parts[2].hasPrefix("run_"), parts[2].count > 4
      else { return nil }
      self = .run(parts[2], in: parts[0])
      guard url.absoluteString == self.url.absoluteString else { return nil }
    case ("call", 1):
      guard parts[0].hasPrefix("act_"), parts[0].count > 4 else { return nil }
      self = .call(parts[0])
    case ("device", 1): self = .device(parts[0])
    case ("mac", 0): self = .mac
    case ("phone", 0): self = .phone
    case ("rooms", 0): self = .rooms
    case ("rooms", 1): self = .part(parts[0])
    default: return nil
    }
  }

  /// A file with a shared bot that the system opens with this app. No notice and no address leads to a file, so `init`
  /// takes none.
  public static func opening(file url: URL) -> AppLink? {
    SharedBotFile.isOne(url) ? .sharedBot(.file(url)) : nil
  }

  public var url: URL {
    if case .sharedBot(let source) = self { return source.url }
    return URL(string: "\(Self.scheme)://\(path)")!
  }

  private var path: String {
    switch self {
    case .thread(let id): "thread/\(id)"
    case .card(let id, let thread): "thread/\(thread)/card/\(id)"
    case .run(let id, let thread): "thread/\(thread)/run/\(id)"
    case .activityThread(let thread): "activity/\(thread)"
    case .device(let id): "device/\(id)"
    case .mac: "mac"
    case .phone: "phone"
    case .rooms: "rooms"
    case .part(let id): "rooms/\(id)"
    case .computer(let id): "computer/\(id)"
    case .call(let id): "call/\(id)"
    case .sharedBot: "share"
    }
  }

  private static func isComputer(_ part: String) -> Bool {
    part.hasPrefix("cmp_") && part.count <= 100
      && part.allSatisfy {
        $0.isASCII && ($0.isLowercase || $0.isNumber || $0 == "_" || $0 == "-")
      }
  }

  private static func isId(_ part: String) -> Bool {
    part.count <= 64 && part.allSatisfy { $0.isASCII && ($0.isLetter || $0.isNumber || $0 == "_") }
  }
}

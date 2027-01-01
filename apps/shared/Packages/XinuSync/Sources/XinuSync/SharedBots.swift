import Foundation
import XinuCompat
import XinuProtocol
import XinuStore

/// A link that holds a whole bot. Only its form is looked at here: what it holds is read by the Mac, and nothing is added
/// by opening one.
public struct SharedBotLink: Hashable, Sendable {
  /// Written anew from the signs of the bot, so nothing else of the address goes on.
  public let url: URL

  private static let schemes: Set<String> = ["xinu", AppLink.scheme]
  /// As `MOST_SIGNS` of the daemon.
  static let longest = 32 * 1024

  /// Nil for anything that is not one.
  init?(_ url: URL) {
    let parts = url.pathComponents.filter { $0 != "/" }
    guard let scheme = url.scheme?.lowercased(), Self.schemes.contains(scheme),
      url.host()?.lowercased() == "share", url.user() == nil, url.password() == nil,
      url.port == nil, url.query() == nil, url.fragment() == nil,
      parts.count == 2, parts[0] == "bot", (1...Self.longest).contains(parts[1].utf8.count),
      parts[1].utf8.allSatisfy(Self.isSign), let whole = URL(string: "xinu://share/bot/\(parts[1])")
    else { return nil }
    self.url = whole
  }

  private static func isSign(_ byte: UInt8) -> Bool {
    switch byte {
    case UInt8(ascii: "a")...UInt8(ascii: "z"), UInt8(ascii: "A")...UInt8(ascii: "Z"),
      UInt8(ascii: "0")...UInt8(ascii: "9"), UInt8(ascii: "-"), UInt8(ascii: "_"):
      true
    default: false
    }
  }
}

/// Where a bot that somebody shared comes from.
public enum SharedBotSource: Hashable, Sendable {
  case link(SharedBotLink)
  case file(URL)

  var url: URL {
    switch self {
    case .link(let link): link.url
    case .file(let url): url
    }
  }

  /// What the Mac reads: the link, or all that stands in the file.
  public func text() async throws -> String {
    switch self {
    case .link(let link): link.url.absoluteString
    case .file(let url): try await SharedBotFile.text(of: url)
    }
  }
}

/// A file that holds a whole bot.
public enum SharedBotFile {
  public enum Problem: Error { case tooLarge, unreadable }

  public static let ending = "xinubot"
  /// As `MOST_FILE` of the daemon, which counts in the same units.
  static let longest = 400_000
  /// No unit takes more bytes than this.
  private static let mostBytes = 3 * longest

  public static func isOne(_ url: URL) -> Bool {
    url.isFileURL && url.pathExtension.lowercased() == ending
  }

  /// It comes from somebody else, so no more of it is read than a shared bot can have.
  @concurrent nonisolated static func text(of url: URL) async throws -> String {
    let isOpen = url.startAccessingSecurityScopedResource()
    defer { if isOpen { url.stopAccessingSecurityScopedResource() } }
    // Else a pipe with this name would keep the app waiting.
    guard (try? url.resourceValues(forKeys: [.isRegularFileKey]))?.isRegularFile == true,
      let handle = try? FileHandle(forReadingFrom: url)
    else { throw Problem.unreadable }
    defer {
      try? handle.close()
      removeCopy(url)
    }
    var data = Data()
    while data.count <= mostBytes {
      let more: Data?
      do { more = try handle.read(upToCount: mostBytes + 1 - data.count) } catch {
        throw Problem.unreadable
      }
      guard let more, !more.isEmpty else { break }
      data.append(more)
    }
    guard data.count <= mostBytes else { throw Problem.tooLarge }
    guard !data.isEmpty, let text = String(data: data, encoding: .utf8) else {
      throw Problem.unreadable
    }
    guard text.utf16.count <= longest else { throw Problem.tooLarge }
    return text
  }

  /// The phone gives the app a copy of its own of a file that is opened with it, and never removes that. On the Mac it is
  /// the file itself, which stays.
  private static func removeCopy(_ url: URL) {
    guard Compat.isPhone else { return }
    let inbox = URL.documentsDirectory.appending(path: "Inbox").resolvingSymlinksInPath()
    let folder = url.resolvingSymlinksInPath().deletingLastPathComponent()
    guard folder.pathComponents == inbox.pathComponents else { return }
    try? FileManager.default.removeItem(at: url)
  }
}

extension Workspace {
  /// What a link or a file holds, and what to know before it is added. It changes nothing, and the Mac keeps nothing of it.
  public func preview(sharedBot text: String) async throws -> SharedBotPreviewAnswer {
    let data = try await engine.once("POST /shared-bots/preview", ["text": .string(text)])
    guard let answer = try? JSONDecoder().decode(SharedBotPreviewAnswer.self, from: data) else {
      throw DaemonError.unreadable
    }
    return answer
  }

  /// The Mac writes its folder, and it is there when the owner has signed that. `name`: only one that the owner chose, so
  /// that a name that is taken already gets a number.
  public func ask(forSharedBot text: String, name: String?, spaces: [Slug]) async throws
    -> NewBotAnswer
  {
    var body: JSONObject = [
      "text": .string(text), "spaces": .array(spaces.map(JSONValue.string)),
    ]
    if let name { body["name"] = .string(name) }
    return try await now(
      Mutation(kind: .other, route: "POST /shared-bots", body: body), reading: NewBotAnswer.self)
  }
}

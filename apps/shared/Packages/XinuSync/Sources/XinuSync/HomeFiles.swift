import Foundation
import XinuProtocol
import XinuStore

/// Where the owner's files stand on the Mac.
public enum HomePath {
  public static let profile = "owner/PROFILE.md"
  public static let standing = "owner/STANDING.md"
  public static let audiences = "owner/audiences.yaml"
  public static let voices = "owner/voices"

  public static func voice(_ voice: Slug) -> String { "\(voices)/\(voice)" }
  public static func card(_ voice: Slug) -> String { "\(voices)/\(voice)/CARD.md" }
  public static func corrections(_ voice: Slug) -> String { "\(voices)/\(voice)/corrections.md" }
  public static func exemplars(_ voice: Slug) -> String { "\(voices)/\(voice)/exemplars" }

  public static func bot(_ bot: Slug) -> String { "bots/\(bot)" }
  public static func settings(_ bot: Slug) -> String { "bots/\(bot)/BOT.yaml" }
  public static func soul(_ bot: Slug) -> String { "bots/\(bot)/SOUL.md" }
  public static func memory(_ bot: Slug, _ space: Slug) -> String {
    "bots/\(bot)/memory/\(space)/MEMORY.md"
  }
}

/// What came of saving a file, or of taking a change back.
public enum FileOutcome: Sendable, Equatable {
  /// The file is at this commit now. Nil when nothing in it was written.
  case saved(commit: String?)
  /// Part of it gives a bot more, and holds only after this change of the rules is signed.
  case waits(ProposalId, commit: String?)
  /// Somebody else changed the file in the meantime, and nothing was saved. `text` is nil when the file is gone.
  case conflict(text: String?, commit: String)
}

/// One change of the files, as `GET /home/history` gives it.
public struct HomeChange: Decodable, Sendable, Equatable, Identifiable {
  public enum Stays: String, Sendable {
    /// A later change touched the same lines.
    case later
    case done
    case first
    case remove
    case unavailable
  }

  public let commit: String
  public let changeId: String
  public let at: Millis
  public let paths: [String]
  /// `create`, `edit`, `remove`, `accept`, `revert`, `import` or `forget`.
  public let verb: String
  /// "owner:dev_1", "bot:poppy" or "system:…".
  public let actor: String
  /// What it changed. Nil when it is too long to be shown.
  public let diff: String?
  /// What taking it back would change now, in every file. Nil when that cannot be done or cannot be shown.
  public let back: String?
  private let stays: String?
  public var id: String { changeId }

  /// Why it cannot be taken back.
  public var reason: Stays? {
    if let stays { return Stays(rawValue: stays) ?? .unavailable }
    // An older Mac can offer to take back a creation or restoration as a plain change of files.
    for path in paths where path.hasPrefix("bots/") && path.hasSuffix("/BOT.yaml") {
      if verb == "create" || back?.contains("--- \(path)\n+++ /dev/null\n") == true {
        return .remove
      }
    }
    guard let back, back.hasPrefix("--- "), back.contains("\n+++ "), back.contains("\n@@ ") else {
      return .unavailable
    }
    return nil
  }
  public var canGoBack: Bool { reason == nil }
}

extension Workspace {
  private struct History: Decodable { let commits: [HomeChange] }

  /// A file, or for a folder the files below it. A file that is not there yet is empty.
  public func homeFile(_ path: String) async throws -> HomeFile {
    do {
      return try await load(ReadPath.path("/home/file", ["path": path]))
    } catch DaemonError.refused(let body) where body.code == .notFound {
      return HomeFile(path: path, text: "", commit: "")
    }
  }

  /// `base` is the commit that the owner has seen the file at.
  public func save(_ path: String, _ text: String, over base: String) async throws -> FileOutcome {
    do {
      return outcome(
        try await now(
          Mutation(
            kind: .other, route: "POST /home/file",
            body: [
              "path": .string(path), "text": .string(text), "baseCommit": .string(base),
            ])))
    } catch DaemonError.refused(let body) where body.code == .conflict {
      guard case .string(let commit)? = body.details?["commit"] else {
        throw DaemonError.refused(body)
      }
      let text: String? = if case .string(let text)? = body.details?["text"] { text } else { nil }
      return .conflict(text: text, commit: commit)
    }
  }

  /// The changes of a file, or of all files below a folder. The newest first.
  public func history(of path: String, limit: Int = 50) async throws -> [HomeChange] {
    let history: History = try await load(
      ReadPath.path("/home/history", ["path": path, "limit": String(limit)]))
    return history.commits
  }

  /// The daemon refuses with `conflict` when a later change stands in the way.
  public func takeBack(_ change: HomeChange) async throws -> FileOutcome {
    guard change.canGoBack else { throw DaemonError.unreadable }
    return outcome(
      try await now(
        Mutation(
          kind: .other, route: "POST /home/revert", body: ["commit": .string(change.changeId)])))
  }

  private func outcome(_ answer: JSONValue) -> FileOutcome {
    let answer: FileEditAnswer? = Lenient.decode(answer)
    guard let change = answer?.pendingId else { return .saved(commit: answer?.commit) }
    return .waits(change, commit: answer?.commit)
  }
}

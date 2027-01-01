import Foundation
import XinuProtocol

/// What `daemon.restore_status` says. It holds ids and numbers, and no text of the owner's.
struct RestoreStatus: Decodable, Equatable {
  let report: RestoreReport?
}

public struct RestoreReport: Decodable, Sendable, Equatable {
  let kind: String
  /// The name of the backup.
  let set: String?
  let setAt: Int
  let epoch: Int
  let ledgerCopy: String
  let remaining: [String]
  let unresolved: [String]
  let lost: [String]?
  /// The backup itself says that it has none of these.
  let lostBefore: [String]?
  let devicesRevoked: Int
  let olderThanPurges: Int
  let unconfirmed: [String]
  let grantsSuspended: [String]
  let automationsHeld: Int
  let accountsToSignIn: [String]
  let settingsToSign: [String]
  /// The version that made the backup, when it is newer than the one here.
  let newer: String?
  let resumedAt: Int?

  /// Of an update. It asks for nothing.
  var isWayBack: Bool { kind == "rollback" }

  /// The report stays until the owner has read it, also when they went on from another device.
  /// What was under way before the backup may have gone out all the same: see `lines`.
  @MainActor var pause: String {
    let state = resumedAt.map { "It was paused until \(BackupModel.day($0))" } ?? "It is paused"
    return "\(state). Putting it back sent nothing."
  }

  /// One line for each thing that is not as it was, what matters most first.
  struct Line: Equatable, Identifiable {
    let symbol: String
    let text: String
    var id: String { text }
  }

  var lines: [Line] {
    var lines: [Line] = []
    let add = { (symbol: String, text: String?) in
      if let text { lines.append(Line(symbol: symbol, text: text)) }
    }
    if ledgerCopy != "ok" {
      add(
        "exclamationmark.triangle",
        "The list of what you deleted is missing. Your devices bring it back when they pair again. Until each has, or "
          + "you revoked it, Xinu Bot stays paused.")
    }
    add(
      "arrow.up.circle",
      newer.map {
        "This backup is from version \($0) of Xinu Bot, and this Mac has an older one. What only the newer one knows "
          + "does not show until you update Xinu Host."
      })
    add(
      "envelope",
      Self.count(unconfirmed.count, "message", "messages") {
        "\($0) may have gone out. Look before you send again."
      })
    add(
      "envelope",
      Self.count(unresolved.count, "message", "messages") { "\($0) you deleted may have gone out." }
    )
    add(
      "doc.text",
      Self.count(remaining.count, "file", "files") { "\($0) may still hold something you deleted." }
    )
    add(
      "photo.badge.exclamationmark",
      Self.count(lost?.count ?? 0, "file", "files") {
        "\($0) did not come back: the backup could not open \(lost?.count == 1 ? "it" : "them")."
      })
    add(
      "photo.badge.exclamationmark",
      Self.count(lostBefore?.count ?? 0, "file was", "files were") {
        "\($0) lost before this backup was made."
      })
    if olderThanPurges > 0 {
      add(
        "clock",
        "This backup is older than something you deleted. It was deleted again, but a copy inside other text can be back."
      )
    }
    add(
      "iphone",
      Self.count(devicesRevoked, "device needs to be paired", "devices need to be paired") {
        "\($0) again, your iPhone first."
      })
    add(
      "link",
      Self.count(accountsToSignIn.count, "connection asks", "connections ask") {
        "\($0) you to sign in."
      })
    add(
      "repeat",
      Self.count(
        automationsHeld + grantsSuspended.count + settingsToSign.count, "thing waits", "things wait"
      ) {
        "\($0) for your signature: routines, permissions and settings."
      })
    if !isWayBack {
      add(
        "pencil",
        "What you changed by hand in the files of your bots, or put there, may not be in a backup until you have said yes to it."
      )
    }
    return lines
  }

  private static func count(
    _ n: Int, _ one: String, _ many: String, _ sentence: (String) -> String
  ) -> String? {
    n == 0 ? nil : sentence("\(n) \(n == 1 ? one : many)")
  }
}

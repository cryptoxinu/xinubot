import Foundation
import XinuProtocol
import XinuSigning
import XinuVerify

/// What the one who runs the computer could do (R-247), in the words of this app. A daemon sends none: it would be the
/// operator's to change. Whoever changes a sentence so that it says something else raises `version`.
public struct HostedNotice: Sendable, Equatable {
  public static let version = 1

  /// How the one who runs the computer calls themselves.
  public let host: String

  public init(host: String) { self.host = host }

  public var title: String { "\(host) runs this computer" }
  public var lines: [String] {
    [
      "Your bot works on a computer that \(host) looks after. Your chats, files and keys are apart from everybody else’s there, and \(host) sees none of them on the screens of Xinu Bot.",
      "Whoever runs a computer can still do more than an app can prevent. \(host) could change the program, read what your bot is working on, or copy what lies on the disk while it is open.",
      "\(host) can stop your bot, limit how much room it has, and remove it. You are told of each time.",
      "\(host) also provides the place where your backups lie. They are sealed with a key that only you have. Lose that key and the computer, and nobody can bring your data back.",
      "Use it only if you trust \(host) with this. You can take a copy with you and leave at any time.",
    ]
  }

  /// Of exactly what was shown.
  public var digest: String {
    sha256Hex(([title] + lines).joined(separator: "\n"))
  }

  func body(daemonPub: String) throws -> OwnerBody {
    guard let hash = Wire.keyHash(daemonPub) else { throw DaemonError.unreadable }
    return .hostedNotice(
      OwnerHostedNotice(
        expiresAt: 0, epoch: 0, deviceId: "", nonce: "", version: Self.version, textDigest: digest,
        daemonKeyHash: hash, host: host))
  }
}

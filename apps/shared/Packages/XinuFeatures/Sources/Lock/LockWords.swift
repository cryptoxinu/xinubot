import Foundation
import XinuCards
import XinuCompat
import XinuProtocol
import XinuSync

/// What is said of the lock (R-703), for somebody who has never heard of keys and sessions.
enum LockWords {
  /// "your face, a finger or your PIN" is what opens the app.
  static var look: String { Compat.isPhone ? "your face or finger" : "your finger" }

  /// One line under You.
  static func card(isOn: Bool, hasPin: Bool) -> String {
    guard isOn else { return "Off" }
    return hasPin ? "On, with a PIN" : "On"
  }

  /// "15 minutes", "1 hour".
  static func idle(_ minutes: Int) -> String {
    Duration.seconds(minutes * 60).formatted(.units(allowed: [.hours, .minutes], width: .wide))
  }

  /// What there is to choose from, with the one that is set now.
  static func idles(with now: Int) -> [Int] { Set([5, 15, 30, 60, 240, now]).sorted() }

  static func way(_ way: RequestWay) -> String {
    switch way {
    case .app: "In the app"
    case .siri: "By Siri"
    case .watch: "On your Watch"
    case .shortcut: "By a shortcut"
    case .widget: "By a widget"
    case .share: "By the share sheet"
    case .notice: "By a notice"
    case .telegram: "By Telegram"
    case .slack: "By Slack"
    case .mail: "By mail"
    case .text: "By text message"
    case .device: "From another device"
    case .unknown: "By another way"
    }
  }

  static func symbol(_ way: RequestWay) -> String {
    switch way {
    case .siri: "waveform"
    case .watch: "applewatch"
    case .shortcut, .widget: "square.grid.2x2"
    case .share: "square.and.arrow.up"
    case .notice: "bell"
    case .telegram, .slack, .text: "bubble"
    case .mail: "envelope"
    case .app, .device, .unknown: Compat.isPhone ? "iphone" : "display"
    }
  }

  static func title(_ kind: Attempt.Kind) -> String {
    switch kind {
    case .whileClosed: "Asked while the app was closed"
    case .wrongPin: "Typed a wrong PIN"
    case .faceFailed: Compat.isPhone ? "Face or finger not recognised" : "Finger not recognised"
    case .newDevice: "A new device was added"
    case .imitator: "Wrote as if they were you"
    case .lookAlike: "Wrote as if they were somebody you know"
    case .harmful: "Sent something harmful"
    case .blocked: "Tried again although blocked"
    case .unknown: "Tried something"
    }
  }

  static func symbol(_ kind: Attempt.Kind) -> String {
    switch kind {
    case .wrongPin: "number"
    case .faceFailed: Compat.isPhone ? "faceid" : "touchid"
    case .newDevice: "iphone"
    case .imitator, .lookAlike: "person.crop.circle.badge.questionmark"
    case .harmful: "exclamationmark.triangle"
    case .blocked: "nosign"
    case .whileClosed, .unknown: "clock"
    }
  }

  // MARK: The PIN

  /// Nil for the right one.
  static func problem(_ said: PinTry, now: Date) -> String? {
    switch said {
    case .open: nil
    case .wrong(let left): wrong(left)
    case .wait(let until): wait(until, now: now)
    case .rests: rests
    case .noLink:
      "Your Mac cannot be reached, and only it knows your PIN. Use \(look), or try again later."
    case .failed: "That did not work. Try again."
    }
  }

  static func problem(_ said: PinAnswer, now: Date) -> String? {
    switch said.state {
    case .set, .off: nil
    case .wrongPin: wrong(said.left)
    case .wait: wait(said.waitUntil.map(Date.init(millis:)), now: now)
    case .rests: rests
    case .unknown: "That did not work. Your PIN is as it was."
    }
  }

  private static func wrong(_ left: Int?) -> String {
    switch left {
    case nil: "That is not your PIN."
    case 1: "That is not your PIN. You can try once more."
    case let left?: "That is not your PIN. You can try \(left) more times."
    }
  }

  private static func wait(_ until: Date?, now: Date) -> String {
    guard let until else { return "Too many wrong tries. Wait a little." }
    return "Too many wrong tries. You can try again \(Words.at(until, now: now))."
  }

  static var rests: String {
    "The PIN rests after too many wrong tries. Open the app with \(look), and it works again."
  }

  /// The Mac says what is wrong with a new PIN or a recovery key, and only it knows. It writes half a sentence.
  static func problem(_ error: any Error) -> String {
    guard case DaemonError.refused(let body) = error, body.code == .invalidArgument,
      !body.message.isEmpty, !MarkedText.hasMarks(body.message)
    else { return Words.problem(error) }
    let end = body.message.last?.isPunctuation == true ? "" : "."
    return body.message.prefix(1).uppercased() + body.message.dropFirst() + end
  }
}

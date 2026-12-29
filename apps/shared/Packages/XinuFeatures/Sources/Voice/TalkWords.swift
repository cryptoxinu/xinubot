import Foundation
import XinuCompat
import XinuSpeech

/// What the app says about talking, in one line each.
enum TalkWords {
  private static var device: String { Compat.deviceWord }

  static func done(_ said: SaidSetting, _ now: TalkValues) -> String {
    switch said {
    case .speakReplies(.off): "Answers are not read aloud"
    case .speakReplies(.headphones): "Answers are read aloud with headphones"
    case .speakReplies(.always): "Answers are read aloud when you speak"
    case .sendOnRelease(true): "What you say goes when you let go"
    case .sendOnRelease(false): "What you say waits for Send"
    case .slower, .faster: "Reads at \(rate(now.rate)) speed"
    }
  }

  static func rate(_ rate: Double) -> String {
    rate == 1 ? "normal" : "\(rate.formatted(.number.precision(.fractionLength(0...2))))×"
  }

  static func speed(_ rate: Double) -> String { "\(self.rate(rate)) speed" }

  static func failure(_ failure: TalkFailure) -> String {
    switch failure {
    case .microphoneDenied: "Xinu Bot may not use the microphone. You can allow it in Settings."
    case .modelMissing: "This \(device) cannot turn speech into text by itself. You can type."
    case .languageUnsupported: "This \(device) does not understand your language yet. You can type."
    case .interrupted: "Listening stopped before you were done."
    case .noSpeech: "I did not hear anything"
    case .tooLong: "Five minutes is the most at once. Your words are in the field."
    case .audioUnavailable: "The microphone is not available right now"
    case .unfinished: "I may have missed the end. Look at your words before you send them."
    }
  }

  static func note(_ note: TalkNote) -> String {
    switch note {
    case .fellSilent: "You said nothing for a minute, so listening stopped."
    case .notStopped: "Not stopped: no connection"
    case .downloaded: "It is here. You can talk now."
    case .downloadFailed: "The download did not work. Try again later."
    case .allowed: "You can talk now."
    case .noVoice: "There is no voice for your language on this \(device)."
    }
  }

  static func live(_ state: LiveTalk.State) -> String {
    switch state {
    case .off, .failed: ""
    case .opening, .ending: moment
    case .listening: listening
    case .thinking: "At work"
    case .speaking: "Speaking"
    case .held(.byOwner): "Paused"
    case .held(.covered): "Waiting"
    case .held(.inCall): "Paused for your call"
    case .held(.interrupted): "Another app took the sound"
    }
  }

  static func live(_ note: LiveTalk.Note) -> String {
    switch note {
    case .noConnection: "No connection. What you say is kept and goes when it is back."
    case .inField: "What you said last is in the field."
    case .notStopped: "Not stopped: no connection"
    case .noVoice: "There is no voice for your language on this \(device)."
    case .fellSilent: "Nobody spoke for three minutes, so the live talk ended."
    case .outLoud: "The rest was not read over the loudspeaker."
    }
  }

  static let aboutLive =
    "In a live talk you speak freely and hear the answers, also over the loudspeaker. Speak over an answer and it stops. The words appear in the talk, and work goes on when you end it. It ends by itself when the screen locks, or when nobody has spoken for three minutes."

  static let whyMicrophone =
    "Your words become text on this \(Compat.deviceWord). The sound never leaves it."
  static let inCall = "Not available during a call"
  static let moment = "One moment"
  static let listening = "Listening"
  static let reading = "Reading aloud"
  static let leaving = "Goes in a moment"
  static let readAloud = "Read answers aloud when you speak to me?"

  static func worn(_ device: String) -> String {
    "Do you wear “\(device)”? I cannot tell headphones from a loudspeaker here."
  }
  static func isWorn(_ worn: Bool) -> String { worn ? "on my ears" : "a loudspeaker" }
  static let isUnsaid = "not known yet"
  static let overBluetooth =
    "Over Bluetooth I read aloud only on a device that you have said you wear."

  static let inEnglish = "I understand “Stop” and spoken settings only in English for now."

  static func download(_ language: String, bytes: Int64?) -> String {
    let size = bytes.map { " (\($0.formatted(.byteCount(style: .file))))" } ?? ""
    return "To understand \(language), this \(device) needs a download from Apple\(size)."
  }

  static func downloading(_ part: Double?) -> String {
    part.map { "Downloading, \($0.formatted(.percent.precision(.fractionLength(0))))" }
      ?? "Your \(device) is downloading what it needs"
  }

  static func offer(_ language: String) -> String { "Listen for \(language) from now on?" }

  static func language(_ identifier: String) -> String {
    Locale.current.localizedString(forIdentifier: identifier) ?? identifier
  }

  static func sample(_ bot: String) -> String { "Hello, this is \(bot). This is how I sound." }

  static func when(_ when: TalkValues.SpeakReplies) -> String {
    switch when {
    case .off: "never"
    case .headphones: "with headphones"
    case .always: "always"
    }
  }
  static func sends(_ onRelease: Bool) -> String {
    onRelease ? "goes when you let go" : "waits for Send"
  }
}

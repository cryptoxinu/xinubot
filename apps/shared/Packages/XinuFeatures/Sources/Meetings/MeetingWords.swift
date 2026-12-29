import Foundation
import XinuCompat
import XinuProtocol
import XinuSpeech
import XinuSync

enum MeetingWords {
  static func title(_ meeting: MeetingRecord) -> String {
    meeting.title.isEmpty ? "Meeting" : meeting.title
  }

  static func line(_ meeting: MeetingRecord, now: Date) -> String {
    let day = SuggestionWords.date(meeting.startedAt, now: now)
    let state =
      switch meeting.state {
      case .taking: "being written down"
      case .ended: meeting.lines == 0 ? "nothing was said" : "notes are on their way"
      case .written: length(meeting)
      case .unknown: ""
      }
    return state.isEmpty ? day : "\(day), \(state)"
  }

  private static func length(_ meeting: MeetingRecord) -> String {
    guard let end = meeting.endedAt else { return "" }
    let minutes = max(1, Int((Double(end - meeting.startedAt) / 60_000).rounded()))
    guard minutes >= 60 else { return minutes == 1 ? "1 minute" : "\(minutes) minutes" }
    let rest = minutes % 60
    return "\(minutes / 60) h" + (rest == 0 ? "" : " \(rest) min")
  }

  /// A place in the transcript, as the bots write it too.
  static func clock(_ at: Int) -> String {
    let seconds = at / 1000
    let (hours, minutes, rest) = (seconds / 3600, seconds / 60 % 60, seconds % 60)
    let end = String(format: "%02d", rest)
    return hours == 0
      ? "\(minutes):\(end)" : "\(hours):\(String(format: "%02d", minutes)):\(end)"
  }

  static func task(_ task: MeetingTask) -> String {
    let more = [task.who, task.due].compactMap(\.self).filter { !$0.isEmpty }
    return more.isEmpty ? task.text : "\(task.text) (\(more.joined(separator: ", ")))"
  }

  static func problem(_ no: MeetingDesk.No) -> String {
    switch no {
    case .waiting:
      "macOS asks whether Xinu Bot may listen. Choose Allow, and the notes begin by themselves."
    case .refused:
      "Xinu Bot may not use the microphone. Allow it in System Settings, Privacy & Security, Microphone."
    case .busy: "This Mac takes notes of a meeting already."
    case .unsupported: "This Mac cannot write down what is said in your language."
    case .noRoom: "The disk of this Mac is full, so nothing could be kept. Make some room first."
    case .failed: "The sound did not start. Look whether another program holds the microphone."
    }
  }

  static func trouble(_ trouble: MeetingNow.Trouble) -> String {
    switch trouble {
    case .deaf: "No microphone. I try again."
    case .noModel: "This Mac still loads its words. What is said is kept until then."
    case .noRoom:
      "The disk of this Mac is full. Make some room: until then this is kept in memory only."
    case .noMacSound:
      "I hear only this room, not what the Mac plays. I try again. macOS allows it in System Settings, Privacy & Security, Screen & System Audio Recording."
    }
  }

  static let sign = "Taking notes of a meeting"
  /// There from the first moment on, whichever way it began.
  static let reminder = "Tell the people there that you take notes."
  static func hears(_ hearsMac: Bool) -> String {
    hearsMac ? "this room and what the Mac plays" : "this room"
  }
  static func sound(isKept: Bool) -> String {
    isKept ? "kept on this Mac" : "thrown away once it is written down"
  }
  static let about =
    "What is said becomes text on this Mac. The sound never leaves it. Your bot writes a summary, decisions, tasks and open questions when the meeting is over. "
    + reminder
  static let onPhone =
    "Your Mac takes the notes: Meeting Notes in its menu bar, or ask a bot there. They stand here as soon as they are written."
}

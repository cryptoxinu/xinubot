import Foundation
import XinuCards
import XinuProtocol
import XinuVerify

/// What the app says of a call to a business: on its card, on the sheet that is signed and in the list of what waits.
enum CallWords {
  static func number(_ number: String) -> String { VerifiedCall.inWriting(number) }

  static func question(_ call: CallCard) -> String {
    if call.way == .in { return answered(call) }
    return switch call.step {
    case .number: "Where can they call you back?"
    case .code: "Type the code that was sent to you"
    case .sheet: "Call \(call.business)?"
    case .checking: "Checking everything once more"
    case .calling: "Calling \(call.business)"
    case .over: over(call.outcome)
    case .unknown: "A call"
    }
  }

  /// Of a call that the bot has answered.
  private static func answered(_ call: CallCard) -> String {
    guard call.step == .over else { return "\(call.business) is calling" }
    return switch call.caller?.kind {
    case .spam: "An unwanted call, ended"
    case .urgent: "\(call.business) called, and it was urgent"
    default: "\(call.business) called"
    }
  }

  static func over(_ outcome: CallOutcome?) -> String {
    switch outcome {
    case .done: "They answered"
    case .cut: "The call was cut off"
    case .voicemail: "A machine answered"
    case .busy: "The line was busy"
    case .noAnswer: "Nobody answered"
    case .failed: "The call did not go through"
    case .notCalled: "Nothing was dialled"
    case .closed: "Closed. Nobody is called"
    // The Mac says "unknown" by this very word, and a word that this app does not know proves no more.
    case .unknown, nil: "Nobody can say whether this call took place"
    }
  }

  static func symbol(_ call: CallCard) -> String {
    if call.way == .in { return "phone.arrow.down.left" }
    guard call.step == .over else { return "phone" }
    return switch call.outcome {
    case .done: "checkmark"
    case .closed, .busy, .noAnswer, .voicemail: "phone"
    default: "exclamationmark.triangle"
    }
  }

  /// Who is called, and where.
  static func line(_ call: CallCard) -> String {
    if call.number.isEmpty { return "Their number was hidden" }
    return call.way == .in ? number(call.number) : "\(call.business), \(number(call.number))"
  }

  static let act = "Call once"
  /// What the system shows while it looks at the face.
  static func prompt(_ call: VerifiedCall) -> String { "Call \(call.sheet.business) once" }

  // MARK: The sheet

  static func about(_ about: CallSheet.About) -> String {
    switch about {
    case .table: "A table"
    case .openingHours: "Opening hours"
    case .appointment: "An appointment"
    case .question: "A question"
    }
  }

  static func list(_ all: [String]) -> String {
    all.isEmpty ? "Nothing" : all.joined(separator: "\n")
  }

  /// The only kind of number that a sheet can have.
  static let kind = "A landline in the United States. The business pays nothing for the call"

  static func hours(_ hours: CallHours) -> String {
    let times = hours.open.map { "\(days($0.days)), \($0.from) to \($0.to)" }
    return (times + ["In the time zone \(hours.zone)", "Its page says: “\(hours.said)”"])
      .joined(separator: "\n")
  }

  /// 0 is Sunday. The names are written out, as three days in a row are read more surely than "Mon-Wed".
  private static func days(_ days: [Int]) -> String {
    let names = [
      "Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday",
    ]
    return days.map { names.indices.contains($0) ? names[$0] : "Day \($0)" }
      .joined(separator: ", ")
  }

  static func longest(_ seconds: Int) -> String {
    let words = seconds % 60 == 0 ? minutes(seconds / 60) : "\(seconds) seconds"
    return "\(words). Then the line hangs up by itself"
  }

  private static func minutes(_ count: Int) -> String {
    count == 1 ? "1 minute" : "\(count) minutes"
  }

  static func most(_ micro: Int) -> String {
    "\(money(micro)), for the last look-ups, the line and the voice together"
  }

  /// Rounded up: a sheet never names less than what it allows.
  static func money(_ micro: Int) -> String {
    (Double((micro + 9_999) / 10_000) / 100).formatted(.currency(code: "USD"))
  }

  static func lookUps(_ lookUps: CallLookUps) -> String? {
    guard lookUps.count > 0 else { return nil }
    let count = lookUps.count == 1 ? "1 look-up" : "\(lookUps.count) look-ups"
    return "\(money(lookUps.micro)) for \(count) of the number. The price above does not hold it"
  }

  static let once =
    "This is for one call. If the line is busy, or nobody can say whether the call took place, nothing dials again without a new signature."
  static let kept =
    "No sound of the call is kept. You can read along while it runs, and a short note says what came of it. The words go when it is over, unless you have chosen to keep them."

  // MARK: The phone service and answering

  /// The only one so far.
  static let service = "Telnyx"

  static func voice(_ voice: CallVoice) -> String {
    switch voice {
    case .gemini: "Gemini"
    case .grok: "Grok"
    case .openai: "OpenAI"
    case .unknown(let name): name
    }
  }

  static func times(_ times: AnsweringTimes?) -> String {
    guard let times else { return "It offers none, and takes a message" }
    let open = times.open.map { "\(days($0.days)), \($0.from) to \($0.to)" }
    let moves =
      times.mayMove
      ? "It may offer free times and move one that it made" : "It may offer free times"
    return (open + ["In the time zone \(times.zone)", "\(minutes(times.minutes)) each", moves])
      .joined(separator: "\n")
  }

  static func month(_ sheet: AnsweringSheet) -> String {
    "\(minutes(sheet.mostSeconds / 60)) and \(money(sheet.mostMicro)) for each call, \(money(sheet.monthMicro)) in a month"
  }

  static func hasPage(_ view: CallsView) -> Bool {
    view.canCall || view.line != nil || !view.lines.isEmpty
  }

  static func card(_ view: CallsView) -> String {
    if view.answers { return "A bot answers for you" }
    return switch view.line?.state {
    case .on: "Your bots can call for you"
    case .closed: "The phone service has stopped"
    default: "Not connected yet"
    }
  }

  // MARK: While it runs

  static func title(_ stand: CallStand) -> String {
    switch stand.speaker {
    case .here: return "You are speaking"
    case .elsewhere: return "You are speaking on another device"
    case .onPhone: return "You are speaking on your phone"
    case .taking: return "Putting you on the line"
    case .phoneRings: return "Your phone rings"
    case .bot: break
    }
    guard let live = stand.call.live else {
      return stand.call.step == .checking ? "Checking everything once more" : "Ringing"
    }
    return switch live.needs {
    case .who: "They ask who is speaking"
    case .urgent: "It is urgent, or somebody is upset"
    case .asked: "They want to speak with you"
    default: live.waits == true ? "On hold" : "Your bot is speaking"
    }
  }

  static func symbol(_ stand: CallStand) -> String {
    if stand.speaker.isOwner { return "mic" }
    if stand.speaker == .phoneRings { return "phone" }
    return stand.call.live?.needs == nil ? "waveform" : "hand.raised"
  }

  /// With whom, for how long, and how long they still wait for the owner.
  static func line(_ stand: CallStand, now: Date) -> String {
    let call = stand.call
    guard let live = call.live else { return line(call) }
    var parts = [call.business, clock(from: Date(millis: live.since), to: now)]
    if stand.speaker == .bot, live.needs != nil, let until = live.until {
      parts.append("they wait \(clock(from: now, to: Date(millis: until))) more")
    }
    return parts.joined(separator: " · ")
  }

  private static func clock(from start: Date, to end: Date) -> String {
    Duration.seconds(max(0, end.timeIntervalSince(start)).rounded(.down))
      .formatted(.time(pattern: .minuteSecond))
  }

  static func who(_ who: CallLine.Who, _ call: CallCard) -> String {
    switch who {
    case .bot: "Your bot"
    case .owner: "You"
    default: call.business
    }
  }

  static func said(_ line: CallLine) -> String {
    switch line.state {
    case .hearing: "\(line.text) …"
    case .cut: "\(line.text) –"
    default: line.text
    }
  }

  static func aloud(_ line: CallLine, _ call: CallCard) -> String {
    let who = who(line.who, call)
    return switch line.state {
    case .hearing: "\(who), still speaking: \(line.text)"
    case .cut:
      line.who == .them
        ? "\(who), not heard to the end: \(line.text)" : "\(who), interrupted: \(line.text)"
    default: "\(who): \(line.text)"
    }
  }

  static func noText(_ call: CallCard) -> LocalizedStringResource {
    call.hasText == true
      ? "The text comes when your Mac is connected." : "The text of this call was not kept."
  }

  // MARK: Afterwards

  static func maybe(_ name: String) -> String {
    "\(name). Your address book has this number under that name, but anybody can show any number"
  }

  static func state(of promise: CallPromise) -> String? {
    switch promise.state {
    case .made, .open: nil
    case .unsure: "Nobody can say whether it stands in your calendar. Look there"
    case .undoing: "It is being taken back"
    case .undone: "Taken back. They were not told"
    case .stays: "It could not be taken back"
    case .unknown: "This version of the app cannot say how it stands"
    }
  }

  static func parts(_ costs: CallCosts) -> String {
    "\(money(costs.lineMicro)) for the line, \(money(costs.voiceMicro)) for the voice, \(money(costs.lookUpMicro)) for look-ups"
  }

  static func cost(_ call: CallCard) -> String? {
    let time = call.seconds.flatMap { $0 == 0 ? nil : "\($0 / 60) min \($0 % 60) s" }
    let parts = [time, call.costMicro.map(money)].compactMap(\.self)
    return parts.isEmpty ? nil : parts.joined(separator: ", ")
  }
}

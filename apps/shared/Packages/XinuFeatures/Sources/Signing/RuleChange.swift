import Foundation
import XinuCards

/// A change of the rules as a question that anybody understands: what it does and where, and how to take it back. All of it
/// comes out of the lines that get signed, never out of what is said beside them.
struct RuleChange: Equatable {
  /// Without its question mark, for Face ID says it too.
  let title: String
  let act: String
  /// Nil when the change gives nobody anything, so that there is nothing to take back.
  let takeBack: String?

  static let other = RuleChange("Change what your bots may do", "Change this")

  private init(_ title: String, _ act: String, _ way: Way? = nil) {
    (self.title, self.act) = (title, act)
    takeBack = way.map { "To take this back, open \($0.words)." }
  }

  private enum Way {
    case signIns, connections, rules, devices
    case bot(String)

    var words: String {
      switch self {
      case .signIns: "“You”, then “Models”, then “Sign-ins”"
      case .connections: "“You”, then “Connections”"
      case .rules: "“You”, then “What bots may do”, then “All the rules”"
      case .devices: "“You”, then your Mac, then “Devices”"
      case .bot(let name): "\(name)’s page, then “May do”, then “All the rules”"
      }
    }
  }

  init(_ text: String) {
    let settings = ChangeWords.settings(text)
    let said = ChangeWords.lines(text).compactMap {
      if case .plain(let words) = $0 { words } else { nil }
    }
    let found = settings.map { Self.one($0, said) }
    // Several at once have one title when they do the same, such as one sign-in for two spaces.
    guard let first = settings.first, text.hasPrefix(first.line),
      let change = found.first ?? nil, found.allSatisfy({ $0?.act == change.act })
    else {
      let isBack = text.hasPrefix("denial ") || text.hasPrefix("No longer \"Never\"")
      self =
        isBack && text.split(separator: "\n").count <= 2
        ? RuleChange("Take back a “Never”", "Take it back") : .other
      return
    }
    let places = settings.map { Self.place($0) }
    guard settings.count > 1 else {
      self = change
      return
    }
    let stems = Set(zip(found, places).map { one, place in Self.stem(one?.title ?? "", place) })
    guard stems.count == 1, let stem = stems.first, !places.contains(nil) else {
      self = .other
      return
    }
    self.title =
      "\(stem) in "
      + places.compactMap(\.self).formatted(.list(type: .and).locale(.init(identifier: "en")))
    (act, takeBack) = (change.act, found.compactMap { $0?.takeBack }.first)
  }

  /// The space, where the title ends in it.
  private static func place(_ setting: ChangeWords.Setting) -> String? {
    guard setting.kind == "provider_entry" else { return nil }
    return setting.key.split(separator: "/").first.map { Words.space(String($0)) }
  }

  private static func stem(_ title: String, _ place: String?) -> String {
    guard let place, title.hasSuffix(" in \(place)") else { return title }
    return String(title.dropLast(" in \(place)".count))
  }

  private static func one(_ setting: ChangeWords.Setting, _ said: [String]) -> RuleChange? {
    switch setting.kind {
    case "provider_entry": signIn(setting, said)
    case "bot_permission": right(setting)
    case "thing_setting": thing(setting)
    case "denial": RuleChange("Take back a “Never”", "Take it back")
    default: nil
    }
  }

  // MARK: Models

  private static func signIn(_ setting: ChangeWords.Setting, _ said: [String]) -> RuleChange? {
    let parts = setting.key.split(separator: "/", maxSplits: 1).map(String.init)
    guard parts.count == 2 else { return nil }
    let place = Words.space(parts[0])
    let name = company(said, place) ?? Words.space(parts[1])
    if setting.after == "null" || setting.after == "not set" {
      return RuleChange("Stop using \(name) in \(place)", "Stop using it")
    }
    return RuleChange("Let \(name) answer in \(place)", "Let it answer", .signIns)
  }

  /// As the signed sentence names it. A name that the owner typed can be that of any company, so it is left out here, and
  /// stands behind its address in the sentence.
  private static func company(_ said: [String], _ place: String) -> String? {
    for line in said {
      let name: Substring? =
        if let every = line.firstMatch(of: /^\S+ may use every model of (.+) through this sign-in/)
        {
          every.1
        } else if line.hasSuffix(" may answer in \(place).") {
          line.dropLast(" may answer in \(place).".count)
        } else { nil }
      let plain = name?.prefix { $0 != "(" }.trimmingCharacters(in: .whitespaces) ?? ""
      if !plain.isEmpty { return plain }
    }
    return nil
  }

  // MARK: Bots

  private static func right(_ setting: ChangeWords.Setting) -> RuleChange? {
    let parts = setting.key.split(separator: ".", maxSplits: 1).map(String.init)
    guard parts.count == 2 else { return nil }
    let bot = Words.space(parts[0])
    let way: Way? = setting.loosens ? .bot(bot) : nil
    return switch (parts[1], setting.after) {
    case ("mode", #""run_everything""#):
      RuleChange("Let \(bot) work without asking", "Let it work", way)
    case ("mode", #""read_only""#):
      RuleChange("Let \(bot) only look things up", "Only look things up", way)
    case ("mode", _): RuleChange("Let \(bot) ask before it does something", "Ask first", way)
    case ("primary", "true"): RuleChange("Make \(bot) your main bot", "Make it the main bot", way)
    case ("spaces", _): RuleChange("Change where \(bot) works", "Change this", way)
    case ("tools.allow", _): RuleChange("Change what \(bot) may use", "Change this", way)
    case ("tools.pinned", _): RuleChange("Change what \(bot) keeps at hand", "Change this", way)
    case ("peers_readable", _):
      RuleChange("Change whose notes \(bot) may read", "Change this", way)
    default: nil
    }
  }

  // MARK: Things

  private static func thing(_ setting: ChangeWords.Setting) -> RuleChange? {
    let (key, after) = (setting.key, setting.after)
    let isOn = after == "true"
    let rules: Way? = setting.loosens ? .rules : nil
    let connections: Way? = setting.loosens ? .connections : nil
    switch key {
    case "mac_approval_on_host":
      return after == #""allow""#
        ? RuleChange("Let Touch ID on your bots’ Mac approve too", "Let it approve", .rules)
        : RuleChange("Approve only on your other devices", "Only there")
    case "undo_seconds":
      return RuleChange("Change how long you can undo a message", "Change this", rules)
    case "mac:licence_confirmed":
      return RuleChange("Accept Apple’s terms for the bot’s own Mac", "Accept the terms")
    case "mac:kept_places":
      return RuleChange("Change what the bot’s own Mac never opens", "Change this", rules)
    default: break
    }
    if key.hasPrefix("local_only.") {
      let space = Words.space(String(key.dropFirst("local_only.".count)))
      return isOn
        ? RuleChange("Keep words from \(space) out of web searches", "Keep them out")
        : RuleChange("Let words from \(space) go into web searches", "Let them go", rules)
    }
    if let mac = key.wholeMatch(of: /mac:([\w\-]+):(enabled|always_ready)/) {
      let its = "the bot’s own Mac for \(Words.space(String(mac.1)))"
      guard mac.2 == "enabled" else {
        return after == "null" || after == "not set"
          ? RuleChange("Stop keeping \(its) ready", "Stop it")
          : RuleChange("Keep \(its) always ready", "Keep it ready", rules)
      }
      return isOn
        ? RuleChange("Switch on \(its)", "Switch it on", rules)
        : RuleChange("Switch off \(its)", "Switch it off")
    }
    if key.wholeMatch(of: /node:\w+:ns:house/) != nil {
      return after == "null" || after == "not set"
        ? RuleChange("Stop using a house through your Mac there", "Stop it")
        : RuleChange("Use the things of a house through your Mac there", "Use them", .devices)
    }
    if let mac = key.wholeMatch(of: /node:\w+:ns:(desk|shell)/) {
      let isBack = after == "null" || after == "not set"
      guard mac.1 == "desk" else {
        return isBack
          ? RuleChange("Run no more commands on your other Mac", "Stop it")
          : RuleChange("Run commands on your other Mac when you ask", "Let them", .devices)
      }
      return isBack
        ? RuleChange("Stop using the screen of your other Mac", "Stop it")
        : RuleChange("Use the screen of your other Mac when you ask", "Let them", .devices)
    }
    if key.hasPrefix("send.") {
      return RuleChange("Change which messages you see before they go", "Change this", rules)
    }
    if let found = connection(key, after, connections) { return found }
    if key.hasPrefix("skill:") {
      return after.contains(#""enabled":true"#)
        ? RuleChange("Let your bots work this way", "Let them", rules)
        : RuleChange("Stop your bots from working this way", "Stop it")
    }
    return act(setting)
  }

  private static func connection(_ key: String, _ after: String, _ way: Way?) -> RuleChange? {
    let isOn = after == "true"
    if key.wholeMatch(of: /mail:\S+:sends/) != nil {
      return isOn
        ? RuleChange("Let mail go out from this account", "Let it go out", way)
        : RuleChange("Stop mail from going out", "Stop it")
    }
    if key.wholeMatch(of: /(mail|slack):\S+:starts_work/) != nil {
      let what = key.hasPrefix("mail") ? "new mail" : "new messages in Slack"
      return isOn
        ? RuleChange("Let \(what) start work", "Let it start work", way)
        : RuleChange("Stop \(what) from starting work", "Stop it")
    }
    if key.wholeMatch(of: /slack:\S+:conversation:\S+/) != nil {
      return switch after {
      case #""write""#:
        RuleChange("Let your bots write in this Slack conversation", "Let them write", way)
      case #""none""#: RuleChange("Close this Slack conversation to your bots", "Close it")
      default: RuleChange("Let your bots only read in this Slack conversation", "Only read", way)
      }
    }
    let isGone = after == "null" || after == "not set"
    if key.hasPrefix("telegram.") {
      return isGone
        ? RuleChange("Stop using your Telegram bot", "Stop using it")
        : RuleChange("Use your Telegram bot", "Use it", way)
    }
    if key.hasPrefix("notes.") {
      return isGone
        ? RuleChange("Stop your bots from reading your notes", "Stop it")
        : RuleChange("Let your bots read your notes", "Let them read", way)
    }
    if key.hasPrefix("sheet:") {
      return isGone
        ? RuleChange("Stop following a sheet that others can open", "Stop it")
        : RuleChange("Let a tracker follow a sheet that others can open", "Let it follow", way)
    }
    if key.hasPrefix("connection."), key.hasSuffix(".paused"), after == "false" {
      return RuleChange("Let your bots use this account again", "Let them use it", way)
    }
    if key.hasPrefix("browser.account.") {
      return RuleChange("Change which bots may use this login", "Change this", way)
    }
    if key.hasPrefix("browser.site.") {
      let site = key.dropFirst("browser.site.".count)
      return RuleChange("Change what your bots may press on \(site)", "Change this", way)
    }
    if key.hasPrefix("browser.control_site.") {
      let site = key.dropFirst("browser.control_site.".count)
      return isOn
        ? RuleChange("Close \(site) to your bots", "Close it")
        : RuleChange("Open \(site) to your bots again", "Open it again", way)
    }
    return nil
  }

  /// One act, for a bot or for all: "Let Poppy create an event in Work without asking".
  private static func act(_ setting: ChangeWords.Setting) -> RuleChange? {
    guard let parts = RuleWords.parts(of: setting.key) else { return nil }
    let who = parts.bot.map(Words.space)
    let place = parts.space.map { " in \(Words.space($0))" } ?? ""
    let act = parts.act.hasSuffix("*") ? nil : ActionWords.inSentence(RuleWords.act(parts.act))
    let does = (act ?? "do this") + place
    let way: Way? = !setting.loosens ? nil : who.map(Way.bot) ?? .rules
    return switch setting.after {
    case #""allow""#:
      RuleChange("Let \(who ?? "every bot") \(does) without asking", "Let it do this", way)
    case #""always_ask""#:
      RuleChange("Ask you each time before \(who ?? "a bot") may \(does)", "Ask each time", way)
    case #""block""#: RuleChange("Never let \(who ?? "a bot") \(does)", "Never allow it")
    default: RuleChange("Remove your rule for \(who ?? "every bot")", "Remove the rule", way)
    }
  }
}

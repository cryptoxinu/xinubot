import Foundation
import XinuCards

/// A guide to the signed change. The settings say who can send, and the manifest says what
/// this version adds. An update may be as small as one new permission (R-196).
struct FullAccessWords {
  let title: String
  let consequences: [String]
  let risks: [String]
  let turnOff: String

  init?(_ change: String) {
    guard ChangeWords.isFullAccess(change), !ChangeWords.isDiff(change) else { return nil }
    let signed = ChangeWords.lines(change)
    let settings = signed.compactMap { if case .exact(let line) = $0 { line } else { nil } }
    let choices = settings.filter {
      $0.wholeMatch(of: /thing_setting (?:[\w\-]+\.)?full_access: .* -> \{.*"choice":"on".*/) != nil
    }
    let every = choices.contains { $0.hasPrefix("thing_setting full_access: ") }
    let who = every ? "Bots" : choices.count == 1 ? "This bot" : "These bots"
    let reading = signed.compactMap { line in
      if case .plain(let text) = line { Self.onlyReading(text) } else { nil }
    }
    // The one bot that is signed for only looks things up, so for now the signature changes nothing.
    let waits = !every && choices.count == 1 && !reading.isEmpty
    title =
      waits
      ? "This bot still only looks things up" : "\(who) can do more without asking"
    if every {
      turnOff = "To turn this off, open “You”, choose “What bots may do”, then “Ask first again”."
    } else {
      let page = choices.count == 1 ? "the bot’s page" : "each bot’s page"
      turnOff = "To turn this off, open \(page), choose “May do”, then “Ask first again”."
    }
    let sendsNothing = signed.contains { line in
      if case .plain(let text) = line { text.hasPrefix(Self.nothingSent) } else { false }
    }
    var messages = Self.messages(settings, sendsNothing: sendsNothing)
    if messages.isEmpty, signed.contains(.heading("What this turns on:")) {
      messages = ["Your existing message choices still apply."]
    } else if !every, settings.contains(where: { $0.hasPrefix("thing_setting send.") }) {
      messages.append("Message choices apply to all bots with full access.")
    }
    consequences =
      waits
      ? ["Nothing changes until you give this bot another mode."] + messages
        + Self.unattended(signed, who: "Then this bot")
      : messages + Self.unattended(signed, who: who) + reading
    risks = signed.compactMap { line in
      guard case .plain(let text) = line else { return nil }
      return Self.risk(text, sendsNothing: sendsNothing)
    }
  }

  // Summarize only the warnings in this request. The numbered text stays whole below (CHANGES 667 and 797).
  private static func risk(_ text: String, sendsNothing: Bool) -> String? {
    if text.hasPrefix("Accepted risk 23:") {
      if sendsNothing {
        return
          "Outside text, such as a web page or mail, can trick a bot into changing files. After reading it, a bot asks before it sends a message, unless you signed a permission that covers outside text. Once you sign for a version that can send, a message that gets past that check could also reach people you set to “send”."
      }
      return
        "Outside text, such as a web page or mail, can trick a bot into changing files. After reading it, a bot asks before it sends a message, unless you signed a permission that covers outside text. If that check misses something, a message could still reach people you set to “send”."
    }
    if text.hasPrefix("Accepted risk 25:") {
      return
        "If you or an app starts a bot’s script from your folders, it can use all your permissions."
    }
    if text.hasPrefix("Accepted risk 26:") {
      return "A sender can steer a bot’s reply. Checks can miss amounts or promises."
    }
    return nil
  }

  /// How the daemon names the bots whose mode is to only look things up. Only the beginning is fixed.
  private static func onlyReading(_ text: String) -> String? {
    let start = "Only looking things up is the mode of "
    guard text.hasPrefix(start) else { return nil }
    let names = text.dropFirst(start.count).prefix { $0 != "." }
      .split(separator: ", ").map { Words.space(String($0)) }
    guard !names.isEmpty else { return nil }
    let all = names.formatted(.list(type: .and).locale(Locale(identifier: "en")))
    return names.count == 1
      ? "\(all) only looks things up. That stays so until you give it another mode."
      : "\(all) only look things up. That stays so until you give them another mode."
  }

  /// How the daemon says that nothing on its list reaches other people. Only this beginning is fixed, what follows it may
  /// change. An older daemon does not say it, and then the wider reading stands here.
  private static let nothingSent = "In this version full access lets no bot send by itself"

  /// Full access is not all that lets a message go: a signed permission does, and so does the mode of a bot that works
  /// without asking, in what the owner started and while they are there (`startOf` in policy/steps.ts).
  private static let aloneSendsNothing =
    "Full access alone sends no messages or posts in this version. A message can still go out under another permission you signed. A tool from an outside service can also send one if the bot’s own mode is to work without asking and you are there. “Off” and “Ask each time” still apply."

  private static func messages(_ settings: [String], sendsNothing: Bool) -> [String] {
    var words: [String] = []
    var sends = false
    for setting in settings {
      guard
        let match = setting.wholeMatch(
          of: /thing_setting send\.([a-z_]+): .* -> ("send"|"show"|not set)(?: \(loosens\))?/),
        let kind = PeopleKind(rawValue: String(match.1))
      else { continue }
      let what =
        switch kind {
        case .known: "Messages to people you’ve written to"
        case .wroteFirst: "Messages to people who wrote to you first"
        case .new: "Messages to new people"
        case .group: "Messages to groups and lists"
        case .everybody: "Public posts"
        case .site: "Messages to sites and services"
        }
      if match.2 == #""send""# {
        words.append(
          sendsNothing
            ? "\(what) are set to “send”."
            : "\(what) can go out without your review.")
        sends = true
      } else {
        words.append(
          sendsNothing
            ? "\(what) are set to “show me first”."
            : "You review \(what.lowercased()) before they go out.")
      }
    }
    if sends {
      words.append(
        sendsNothing
          ? "For full access, “send” counts once you sign for a version that can send."
          : "You can’t recall a sent message.")
    }
    return sendsNothing ? [aloneSendsNothing] + words : words
  }

  private static func unattended(_ lines: [ChangeWords.Line], who: String) -> [String] {
    var on = false
    var actions: [String] = []
    for line in lines {
      switch line {
      case .heading(let text):
        on = text == "What this turns on:" || text.hasSuffix(", with what is new in this version:")
      case .point(let text) where on:
        if text.hasPrefix("Write and change files in the folders you opened for writing") {
          if !actions.contains(files) { actions.append(files) }
        } else if text.hasPrefix("Run commands in a closed workspace of its own") {
          if !actions.contains(programs) { actions.append(programs) }
        }
      default: break
      }
    }
    guard !actions.isEmpty else { return [] }
    return ["\(who) can \(actions.joined(separator: " and ")) even while you’re away."]
  }

  private static let files = "change files in folders you opened for writing"
  private static let programs = "run programs in a closed workspace"
}

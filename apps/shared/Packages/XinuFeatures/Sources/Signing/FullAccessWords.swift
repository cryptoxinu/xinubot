import Foundation
import XinuCards

/// Full access on one page and a half: what becomes possible, what can go wrong and how to take it back. All of it comes out
/// of the signed text, which stands whole behind its two folds. An update may be as small as one new permission (R-196).
struct FullAccessWords {
  /// "For every bot".
  let place: String
  /// What this version adds, when that is little enough to name.
  let news: [String]
  let consequences: [String]
  let risks: [String]
  let turnOff: String

  init?(_ change: String) {
    guard ChangeWords.isFullAccess(change), !ChangeWords.isDiff(change) else { return nil }
    let signed = ChangeWords.lines(change)
    let settings = signed.compactMap { if case .exact(let line) = $0 { line } else { nil } }
    let plain = signed.compactMap { if case .plain(let text) = $0 { text } else { nil } }
    let choices = settings.compactMap {
      $0.wholeMatch(
        of: /thing_setting (?:([\w\-]+)\.)?full_access: .* -> \{.*"choice":"on".*/)
    }
    let every = choices.contains { $0.1 == nil }
    let names = choices.compactMap { $0.1.map { Words.space(String($0)) } }
    let who = every ? "Your bots" : Self.list(names)
    let reading = plain.compactMap(Self.onlyReading)
    // The one bot that is signed for only looks things up, so for now the signature changes nothing.
    let waits = !every && choices.count == 1 && !reading.isEmpty
    place = every ? "For every bot" : "For \(Self.list(names))"
    let choose = "and choose “Ask first again”."
    turnOff =
      every
      ? "To take this back, open “You”, then “What bots may do”, \(choose)"
      : "To take this back, open \(names.count == 1 ? "\(names[0])’s page" : "the page of each bot"), then “May do”, \(choose)"

    let points = Points(signed)
    let isUpdate = !points.new.isEmpty
    news = points.new.count <= Self.fewNews ? points.new : []
    let nothingSent = plain.first { $0.hasPrefix(Self.nothingSent) }
    var messages = Self.messages(settings, nothingSent: nothingSent)
    if messages.isEmpty, !points.on.isEmpty {
      messages = ["Your choices about messages still count."]
    } else if !every, settings.contains(where: { $0.hasPrefix("thing_setting send.") }) {
      messages.append("Your choices about messages count for all bots with full access.")
    }
    let reach = Self.reach(
      points.on + (news.isEmpty ? points.new : []), who: waits ? "Then \(who)" : who)
    consequences =
      (waits ? ["Nothing changes until you give \(who) another mode."] : [])
      + (isUpdate && news.isEmpty
        ? ["This version can do \(points.new.count) new things without asking."] : [])
      + reach + (waits ? [] : reading) + messages + Self.limits(points)
    risks = plain.compactMap { Self.risk($0, sendsNothing: nothingSent != nil) }
  }

  /// More of them stand in the fold.
  private static let fewNews = 4

  private struct Points {
    var on: [String] = []
    var new: [String] = []
    /// What still asks and what stays off. An older daemon has one list for both.
    var kept: [String] = []

    init(_ lines: [ChangeWords.Line]) {
      var list: WritableKeyPath<Points, [String]>?
      for line in lines {
        switch line {
        case .heading(let text):
          switch text {
          case "What this turns on:": list = \.on
          case "What still asks you first:", "What stays off:", "What stays off, or still asks:":
            list = \.kept
          case _ where text.hasSuffix(", with what is new in this version:"): list = \.new
          default: list = nil
          }
        case .point(let text): if let list { self[keyPath: list].append(text) }
        case .plain, .exact: list = nil
        }
      }
    }

    func keeps(_ start: String) -> Bool { kept.contains { $0.hasPrefix(start) } }
  }

  private static func reach(_ points: [String], who: String) -> [String] {
    var acts: [String] = []
    if points.contains(where: {
      $0.hasPrefix("Write and change files in the folders you opened for writing")
    }) {
      acts.append("change files in the folders you opened for writing")
    }
    if points.contains(where: { $0.hasPrefix("Run commands in a closed workspace of its own") }) {
      acts.append("run programs in a closed workspace")
    }
    guard !acts.isEmpty else { return [] }
    return ["\(who) can \(acts.joined(separator: " and ")) without asking, even while you’re away."]
  }

  private static func limits(_ points: Points) -> [String] {
    var asks: [String] = []
    if points.keeps("Deleting anything for good") { asks.append("deletes anything for good") }
    if points.keeps("Giving a bot more rights") { asks.append("gets more rights") }
    let all = [
      asks.isEmpty ? nil : "You are still asked before a bot \(asks.joined(separator: " or ")).",
      points.keeps("Spending real money") ? "No bot can spend real money." : nil,
      points.keeps("Anything you set to \"Always ask\"")
        ? "What you set to “Always ask” or “Never” stays that way." : nil,
    ].compactMap(\.self)
    return all.isEmpty ? [] : [all.joined(separator: " ")]
  }

  /// Only the warnings of this request, each in short. The signed words stand whole in the fold (CHANGES 667 and 797).
  private static func risk(_ text: String, sendsNothing: Bool) -> String? {
    if text.hasPrefix("Accepted risk 23:") {
      let undo =
        text.contains("Undo brings your files back for at least 7 days")
        ? " Undo brings them back for at least 7 days." : ""
      let trick =
        "A web page, a mail or a file from outside can trick a bot into changing your files."
      return trick + undo
        + (sendsNothing
          ? " Once you sign for a version that can send, it could also trick a bot into writing to people you set to “send”."
          : " After reading one, a bot asks before it sends a message. If that check misses something, a message could still reach people you set to “send”.")
    }
    if text.hasPrefix("Accepted risk 25:") {
      return
        "A bot can write a script into your folders that you have not read. If you or an app starts it, it can do anything that you can do on your Mac."
    }
    if text.hasPrefix("Accepted risk 26:") {
      return
        "Whoever writes to a bot can steer the answer they get. Checks can miss a price or a promise in it."
    }
    // One that this app has no short words for is said as it is signed.
    return ChangeWords.risk(text)
  }

  /// How the daemon names the bots whose mode is to only look things up. The names are written as elsewhere in the app, and
  /// what such a bot does all the same is said in the words of the daemon.
  private static func onlyReading(_ text: String) -> String? {
    let start = "Only looking things up is the mode of "
    guard text.hasPrefix(start) else { return nil }
    let said = text.dropFirst(start.count).split(separator: ".", maxSplits: 1)
    let names = (said.first ?? "").split(separator: ", ").map { Words.space(String($0)) }
    guard !names.isEmpty else { return nil }
    let all = list(names)
    let line = names.count == 1 ? "\(all) only looks things up." : "\(all) only look things up."
    return said.count == 1 ? line : line + said[1]
  }

  private static func list(_ names: [String]) -> String {
    names.formatted(.list(type: .and).locale(Locale(identifier: "en")))
  }

  /// How the daemon says that nothing on its list reaches other people, and what lets something go all the same. The line
  /// that this app knows is said in short, and stands whole in the fold. Any other is shown as it stands, so the two sides
  /// cannot say different things. An older daemon does not say it, and then the wider reading stands here.
  private static let nothingSent = "In this version full access lets no bot send by itself"

  static let noneSends =
    "Full access alone sends no messages. A bot sends without your OK only with a permission you signed, or when you set it to work without asking and are there."

  private static func messages(_ settings: [String], nothingSent: String?) -> [String] {
    let sendsNothing = nothingSent != nil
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
            ? "\(what) are set to “send”. That counts once you sign for a version that can send."
            : "\(what) can go out without your review.")
        sends = true
      } else {
        words.append(
          sendsNothing
            ? "\(what) are set to “show me first”."
            : "You review \(what.lowercased()) before they go out.")
      }
    }
    if sends, !sendsNothing { words.append("You can’t recall a sent message.") }
    return (nothingSent.map { [$0 == RuleWords.noneSends ? noneSends : $0] } ?? []) + words
  }
}

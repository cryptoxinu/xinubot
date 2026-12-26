import Foundation
import XinuCards
import XinuProtocol
import XinuSync

/// What the page about updates says of the bots: what each of them got, and which parts are still on trial.
enum GrowthWords {
  struct Bot: Equatable, Identifiable {
    let id: String
    let slug: Slug
    let title: String
    let text: String
    /// The changes that wait for the owner.
    var offers: [ProposalId] = []
    /// The version that can be taken back.
    var undo: String?
  }

  struct Trial: Equatable, Identifiable {
    let id: String
    let name: String
    let line: String
    let stands: String
    let isOn: Bool
    let bots: [FeatureOfBot]
  }

  /// Of each bot the newest, and any older one that still asks. What was answered since says nothing any more.
  static func bots(_ status: UpdateStatus?) -> [Bot] {
    var seen: Set<Slug> = []
    return (status?.bots ?? []).sorted { $0.at > $1.at }.compactMap { one in
      let isNewest = seen.insert(one.bot).inserted
      guard isNewest || !one.offers.isEmpty else { return nil }
      return words(one)
    }
  }

  private static func words(_ one: UpdateOfBot) -> Bot? {
    let (name, version) = (one.name, one.version)
    let asks =
      one.offers.isEmpty
      ? nil : "You had changed the same lines, so yours stay until you say otherwise."
    let text: String? =
      switch one.state {
      case .given where one.commit != nil:
        [
          "\(name) got what is new in version \(version). What you changed is still there.", asks,
        ].compactMap(\.self).joined(separator: " ")
      case .given: asks.map { "Version \(version) has something new. \($0)" }
      case .takenBack: "You took back what came with version \(version)."
      case .skipped:
        "What is new in version \(version) could not be added. \(name) works as before, and your Mac tries again when it next starts."
      case .unknown: nil
      }
    guard let text else { return nil }
    return Bot(
      id: "\(one.bot).\(version)", slug: one.bot, title: "New for \(name)", text: text,
      offers: one.offers, undo: one.state == .given && one.commit != nil ? version : nil)
  }

  static func trials(_ features: [FeatureState]) -> [Trial] {
    features.map {
      Trial(
        id: $0.id, name: $0.name, line: $0.line, stands: stands($0), isOn: $0.on, bots: $0.bots)
    }
  }

  /// "On for all your bots but Travel and Mara."
  private static func stands(_ feature: FeatureState) -> String {
    let others = feature.bots.filter { $0.on != feature.on }.map(\.name)
    let names = others.formatted(.list(type: .and).locale(Locale(identifier: "en")))
    if feature.on {
      return others.isEmpty ? "On for all your bots." : "On for all your bots but \(names)."
    }
    return others.isEmpty
      ? "Off. What it kept is still there." : "On for \(names), and off for all others."
  }

  /// Something that Xinu Bot stands on and that ends by itself.
  struct Ending: Equatable, Identifiable {
    let id: String
    let name: String
    /// None where the name says it already.
    let day: String?
    let action: String
  }

  /// The next one first.
  static func endings(_ status: UpdateStatus?, now: Date) -> [Ending] {
    (status?.upkeep ?? []).sorted { $0.at < $1.at }.map { row in
      let at = Date(millis: row.at)
      let day = at.formatted(date: .long, time: .omitted)
      return Ending(
        id: "\(row.kind).\(row.name)", name: row.name,
        day: row.kind == "care" ? nil : at > now ? "Until \(day)" : "Over since \(day)",
        action: row.action)
    }
  }

  /// The notes of a version, each with the bot or the skill that it is about.
  static func lines(_ news: UpdateNews) -> String {
    news.notes.map { note in
      note.name.map { "- \($0): \(note.text)" } ?? "- \(note.text)"
    }.joined(separator: "\n")
  }
}

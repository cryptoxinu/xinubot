import Foundation
import XinuCards
import XinuProtocol
import XinuSync

/// Who somebody can be to the owner, and the voice for each of them: `owner/audiences.yaml`.
struct Audiences: Equatable {
  struct Audience: Codable, Equatable, Identifiable {
    var slug: Slug
    var description: String?
    /// How the owner calls such a person.
    var words: [String]?
    var id: Slug { slug }
  }

  struct Row: Codable, Equatable, Identifiable {
    var space: Slug
    /// "*" for every channel.
    var channel: String?
    var audience: Slug
    var voice: Slug
    var id: String { "\(space).\(channel ?? "*").\(audience)" }
    var isEverywhere: Bool { (channel ?? "*") == "*" }
  }

  var audiences: [Audience]
  var map: [Row]
  /// The voice of a space for everybody else.
  var defaults: [Slug: Slug]

  /// Nil when the file says something else than this version of the app knows.
  init?(_ values: JSONObject) {
    guard let audiences = try? values["audiences"]?.read([Audience].self),
      let map = try? values["map"]?.read([Row].self),
      let defaults = try? values["defaults"]?.read([Slug: Slug].self)
    else { return nil }
    (self.audiences, self.map, self.defaults) = (audiences, map, defaults)
  }

  /// The space of a voice. One voice never stands in two of them, for it would carry the way of one into the other.
  func space(of voice: Slug) -> Slug? {
    map.first { $0.voice == voice }?.space ?? defaults.first { $0.value == voice }?.key
  }

  func audiences(of voice: Slug) -> [Slug] {
    map.filter { $0.voice == voice }.map(\.audience)
      .reduce(into: []) { if !$0.contains($1) { $0.append($1) } }
  }

  static func value(_ audiences: [Audience]) -> JSONValue {
    .array(
      audiences.map {
        var fields: JSONObject = [
          "slug": .string($0.slug), "words": .array(($0.words ?? []).map(JSONValue.string)),
        ]
        if let description = $0.description { fields["description"] = .string(description) }
        return .object(fields)
      })
  }

  static func value(_ map: [Row]) -> JSONValue {
    .array(
      map.map {
        .object([
          "space": .string($0.space), "channel": .string($0.channel ?? "*"),
          "audience": .string($0.audience), "voice": .string($0.voice),
        ])
      })
  }

  /// "Old school friends" as a short name that no other has.
  static func slug(_ name: String, among taken: [Slug]) -> Slug? {
    let plain =
      name.applyingTransform(.toLatin, reverse: false)?
      .applyingTransform(.stripDiacritics, reverse: false)?.lowercased() ?? ""
    let words = plain.split { !($0.isASCII && ($0.isLetter || $0.isNumber)) }
    let slug = String(words.joined(separator: "-").prefix(40))
      .trimmingCharacters(in: CharacterSet(charactersIn: "-"))
    guard !slug.isEmpty else { return nil }
    return ([slug] + (2...99).map { "\(slug)-\($0)" }).first { !taken.contains($0) }
  }
}

/// How a voice writes, as the head of its card says it.
struct VoiceHabits {
  static let registers = ["formal", "business", "neutral", "casual", "close"]
  static let often = ["always", "mixed", "never"]
  static let emoji = ["none", "rare", "ok"]
  static let capitals = ["standard", "lower"]

  /// The words of the app for the words of the file.
  static func words(_ value: String) -> String {
    switch value {
    case "mixed": "sometimes"
    case "none": "never"
    case "rare": "now and then"
    case "ok": "freely"
    case "standard": "as usual"
    case "lower": "nowhere"
    default: value
    }
  }
}

/// A sample of the owner's own writing: one file.
struct VoiceSample: Equatable, Identifiable {
  /// What kind of message it is, in the owner's words, and how the daemon calls it.
  enum Kind: String, CaseIterable, Identifiable {
    case mail = "mail-new"
    case answer = "mail-reply"
    case post = "slack-post"
    case reply = "slack-reply"
    var id: String { rawValue }

    var words: String {
      switch self {
      case .mail: "an email"
      case .answer: "an answer to an email"
      case .post: "a post in Slack"
      case .reply: "an answer in Slack"
      }
    }
    var channel: String {
      switch self {
      case .mail, .answer: "mail"
      case .post, .reply: "slack"
      }
    }
  }

  let path: String
  var id: String { path }

  /// The folder of an exemplar names its kind.
  var kind: String {
    let parts = path.split(separator: "/")
    return parts.count > 1 ? String(parts[parts.count - 2]) : ""
  }
  var title: String {
    Kind(rawValue: kind).map { $0.words.prefix(1).uppercased() + $0.words.dropFirst() }
      ?? Words.space(kind)
  }

  /// The least that the daemon learns from.
  static let leastWords = 3

  static func file(_ text: String, _ kind: Kind, to audience: Slug?, on day: String) -> String {
    var head = PlainData.with(["channel"], .string(kind.channel), in: "", values: [:])
    if let audience {
      head = PlainData.with(["audience"], .string(audience), in: head, values: [:])
    }
    head = PlainData.with(["source"], .string("owner_written"), in: head, values: [:])
    head = PlainData.with(["date"], .string(day), in: head, values: [:])
    return HeadedText(head: head, body: text.trimmingCharacters(in: .whitespacesAndNewlines) + "\n")
      .text
  }

  static func day(_ date: Date, _ calendar: Calendar = .current) -> String {
    let parts = calendar.dateComponents([.year, .month, .day], from: date)
    return String(format: "%04d-%02d-%02d", parts.year ?? 0, parts.month ?? 0, parts.day ?? 0)
  }
}

/// What a voice still needs (contracts, section 11).
enum VoiceNeeds {
  /// So many of the owner's own texts, before a bot may send in this voice without asking.
  static let toSend = 5
  /// Up to so many the daemon offers more.
  static let full = 8

  static func words(_ count: Int) -> String {
    let own = count == 1 ? "1 text of yours" : "\(count) texts of yours"
    if count >= toSend {
      return "It has learnt from \(own). A bot may send in it once you allow that."
    }
    let missing = toSend - count
    let more = missing == 1 ? "1 more" : "\(missing) more"
    return count == 0
      ? "It has seen nothing you wrote yet. With \(toSend) texts of yours, a bot may send in it once you allow that. Until then each message waits for your tap."
      : "It has learnt from \(own). It needs \(more) before a bot may send in it. Until then each message waits for your tap."
  }
}

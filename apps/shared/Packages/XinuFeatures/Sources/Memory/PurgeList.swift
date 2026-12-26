import Foundation
import XinuCards
import XinuProtocol

/// What goes with a purge, and what else has the same words, as the daemon answers it. It is never kept: it would be one
/// more copy of what is to go.
struct PurgeList: Decodable, Equatable, Sendable {
  struct Item: Decodable, Equatable, Identifiable, Sendable {
    let ref: String
    /// What it is, in words of the daemon: "Draft to Kim".
    let title: String
    let preview: String
    let at: Millis
    /// Goes along because of something else on the list.
    let goesWith: Bool?
    var id: String { ref }

    /// "Draft to Kim, 12 March". A line of a file has no day of its own.
    func name(now: Date) -> String {
      guard at > 0 else { return title }
      let date = Date(millis: at)
      let day = Date.FormatStyle.dateTime.day().month(.wide)
      let isThisYear = Calendar.current.isDate(date, equalTo: now, toGranularity: .year)
      return "\(title), \(date.formatted(isThisYear ? day : day.year()))"
    }
  }

  let items: [Item]
  /// Has the same text elsewhere.
  let places: [Item]
  /// Has some of the words, and may say something else.
  let mayHold: [Item]
  let clearOnly: [String]
  let notSearched: [String]
  let notOpened: [String]

  static func path(_ refs: [String]) -> String {
    var parts = URLComponents()
    parts.path = "/memory/search"
    parts.queryItems = [
      URLQueryItem(name: "places", value: "1"),
      URLQueryItem(name: "refs", value: refs.joined(separator: ",")),
    ]
    // A plus sign in a query is read as a space.
    parts.percentEncodedQuery = parts.percentEncodedQuery?.replacing("+", with: "%2B")
    return parts.string ?? parts.path
  }

  /// What gets signed: all that goes by itself, and what the owner ticked.
  func refs(_ named: [String], ticked: Set<String>) -> [String] {
    named + (places + mayHold).map(\.ref).filter(ticked.contains)
  }

  /// What a purge does not reach, in full sentences. Nothing here says that all is gone (S2).
  var limits: [String] {
    let files =
      notOpened.isEmpty
      ? []
      : [
        "These could not be opened, and may still hold it: "
          + notOpened.prefix(Self.shown).joined(separator: ", ")
          + (notOpened.count > Self.shown ? " and \(notOpened.count - Self.shown) more." : ".")
      ]
    let whole =
      clearOnly.isEmpty
      ? []
      : ["Browser profiles, virtual machines and backups can only be cleared as a whole."]
    var said: Set<String> = []
    return files + notSearched.map(Self.words).filter { said.insert($0).inserted } + whole
  }

  private static func words(_ kind: String) -> String {
    switch kind {
    case "binary_files": "Pictures, sound and other files without text were not searched."
    case "linked_files": "What a link in a folder leads to was not searched."
    case "short_values": "Very short words were not searched, as they stand in too many places."
    case "sent_copies", "sent_folder":
      "What you have sent stays with those who got it, and in your Sent folder."
    case "own_mac":
      "The disk of the bot's own Mac was not searched. You can delete that Mac with all its copies in Xinu Host, at the Mac it runs on."
    case "provider_logs": "What a provider of a model has kept stays there."
    default: "Some other places were not searched."
    }
  }
  private static let shown = 3
}

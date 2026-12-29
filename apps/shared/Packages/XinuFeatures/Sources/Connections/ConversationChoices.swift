import Foundation
import XinuCards
import XinuProtocol
import XinuSync

/// The conversations of one account, and what the owner lets bots do in each, before anything is signed.
struct ConversationChoices: Equatable {
  enum Access: CaseIterable, Equatable {
    case read, write, closed

    /// As the daemon takes it. A conversation without a setting of its own is read.
    var value: JSONValue {
      switch self {
      case .read: .null
      case .write: .string("write")
      case .closed: .string("none")
      }
    }
    var words: String {
      switch self {
      case .read: "Read only"
      case .write: "Read and post"
      case .closed: "Closed"
      }
    }
    /// Over those that are so now.
    var heading: String {
      switch self {
      case .read: "Bots read these"
      case .write: "Bots may post here"
      case .closed: "Closed to bots"
      }
    }

    fileprivate init?(_ access: ConnectionChoice.Access?) {
      guard let access else { return nil }
      switch access {
      case .read: self = .read
      case .write: self = .write
      case .none: self = .closed
      case .unknown: return nil
      }
    }
  }

  struct Place: Equatable, Identifiable {
    let id: String
    let title: String
    let kind: String
    /// Somebody of another company reads it too.
    let isShared: Bool
    let key: String
    /// As it is signed, and as the owner wants it.
    let given: Access
    var access: Access
    var isEdited: Bool { access != given }

    /// What kind of conversation it is, where its name does not say it.
    var note: String? {
      let what: String? =
        switch kind {
        case "private": "Private"
        case "dm": "Direct message"
        case "group_dm": "Group message"
        default: nil
        }
      let parts = [what, isShared ? "People of another company read it" : nil].compactMap(\.self)
      return parts.isEmpty ? nil : parts.joined(separator: " · ")
    }
  }

  /// So many changes stand on one sheet to be read and signed.
  static let mostAtOnce = 20

  var places: [Place]
  let incomplete: Bool

  /// One of which this app cannot say what bots may do there is left out.
  init(_ choices: [ConnectionChoice], incomplete: Bool = false) {
    self.incomplete = incomplete
    places = choices.compactMap { choice in
      guard let key = choice.setting, let access = Access(choice.access) else { return nil }
      return Place(
        id: choice.id, title: choice.title, kind: choice.kind, isShared: choice.external == true,
        key: key, given: access, access: access)
    }
    .sorted { one, other in
      (one.isDirect ? 1 : 0, one.title.lowercased()) < (
        other.isDirect ? 1 : 0, other.title.lowercased()
      )
    }
  }

  var edited: [Place] { places.filter(\.isEdited) }
  var isTooMuch: Bool { edited.count > Self.mostAtOnce }
  var canGoOn: Bool { !edited.isEmpty && !isTooMuch }

  /// Under what counts now, so that no row moves away under the finger that has just changed it.
  func places(now access: Access, named words: String) -> [Place] {
    if let id = Self.linked(words) {
      return places.filter { $0.given == access && $0.id == id }
    }
    let wanted = Self.wanted(words)
    let id = wanted.uppercased()
    var matches = places.filter { place in
      place.given == access && (place.id == id || place.titleMatches(wanted))
    }
    // Keep the exact room above the row limit without reordering the other matches or the edits.
    if !wanted.isEmpty,
      let index = matches.firstIndex(where: { $0.id == id })
        ?? matches.firstIndex(where: { $0.isCalled(wanted) }), index > 0
    {
      let exact = matches.remove(at: index)
      matches.insert(exact, at: 0)
    }
    return matches
  }

  /// What to ask Slack for while these words stand in the field: a name, or the conversation of a link. Nil: all of it is
  /// here already, or one letter says too little.
  func search(for words: String) -> String? {
    let wanted = Self.wanted(words)
    guard incomplete, wanted.count > 1, !places.contains(where: { $0.id == wanted }) else {
      return nil
    }
    return String(wanted.prefix(Self.longestName))
  }
  /// Whether nothing else can come for these words: the list is whole, or Slack has answered them.
  func isAnswered(_ words: String, by searched: String?) -> Bool {
    !incomplete || (searched != nil && searched == search(for: words))
  }
  /// The longest name of a channel.
  private static let longestName = 80

  /// People are often typed with an "@", which stands in no name here.
  private static func wanted(_ words: String) -> String {
    if let id = linked(words) { return id }
    let typed = words.trimmingCharacters(in: .whitespacesAndNewlines)
    return typed.hasPrefix("@") ? String(typed.dropFirst()) : typed
  }
  /// The conversation that a link of Slack leads to, as "Copy link" gives it or as it stands in the browser.
  static func linked(_ words: String) -> String? {
    let typed = words.trimmingCharacters(in: .whitespacesAndNewlines)
    guard let link = URLComponents(string: typed.contains("://") ? typed : "https://\(typed)")
    else { return nil }
    let parts = link.path.split(separator: "/").map(String.init)
    let host = link.host?.lowercased() ?? ""
    let id: String? =
      switch (link.scheme?.lowercased(), parts.first) {
      case ("slack"?, _): link.queryItems?.first { $0.name == "id" }?.value
      case ("https"?, "archives"?) where host.hasSuffix(".slack.com") && parts.count > 1: parts[1]
      case ("https"?, "client"?) where host == "app.slack.com" && parts.count > 2: parts[2]
      default: nil
      }
    guard let id, id.wholeMatch(of: /[CDG][A-Z0-9]{1,30}/) != nil else { return nil }
    return id
  }

  /// What Slack found besides. What stands here stays as it is, with what the owner has changed of it.
  mutating func add(_ found: [Place]) {
    let known = Set(places.map(\.id))
    places += found.filter { !known.contains($0.id) }
  }

  mutating func choose(_ access: Access, in id: String) {
    guard let index = places.firstIndex(where: { $0.id == id }) else { return }
    places[index].access = access
  }

  var items: [PolicyNow.Item] {
    edited.map { PolicyNow.Item(kind: "thing_setting", key: $0.key, value: $0.access.value) }
  }
}

extension ConversationChoices.Place {
  fileprivate var isDirect: Bool { kind == "dm" || kind == "group_dm" }

  fileprivate func isCalled(_ wanted: String) -> Bool {
    [wanted, "#\(wanted)"].contains {
      $0.compare(title, options: [.caseInsensitive, .diacriticInsensitive]) == .orderedSame
    }
  }
  fileprivate func titleMatches(_ wanted: String) -> Bool {
    wanted.isEmpty
      || title.range(
        of: wanted, options: [.caseInsensitive, .diacriticInsensitive, .widthInsensitive]) != nil
  }
}

extension ConnectionWords {
  /// Short, so that no word of it breaks at the largest type.
  static func conversations(_ s: String) -> String { "Your bots in \(s)" }
  static let whatConversations =
    "They read every conversation unless you close it, and post only where you let them."
  static let conversationsCount = "What you change here counts once you have signed it."
  static let noConversations = "You are in no conversation there yet."
  static let noSuchConversation = "No conversation has this name."
  static let noConversationThere =
    "This link leads to no conversation that you are in. It may be from another Slack workspace."
  static let notAllSearched =
    "You are in more than can be searched. If yours is missing, paste its link from Slack."
  static let notAllConversations =
    "You are in more than fit here. Type a name, or paste a link from Slack."
  static let searching = "Searching Slack…"
  static let tooManyConversations =
    "That is more than \(ConversationChoices.mostAtOnce) at a time. Sign some of them first."
  static func moreConversations(_ count: Int) -> String {
    count == 1 ? "1 more. Search for its name." : "\(count) more. Search for a name."
  }
}

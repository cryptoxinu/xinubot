import Foundation
import XinuCards
import XinuProtocol

/// Somebody the bots know in one space, as `GET /entities` sends them.
struct KnownPerson: Codable, Equatable, Identifiable, Sendable {
  struct Handle: Codable, Hashable, Sendable {
    let kind: String
    let value: String
    var accountId: String?
    /// Nil: nobody wrote it down.
    var from: EntityNameSource?
    /// No card of an address book has it any more.
    var old: Bool?
  }

  /// Somebody who was joined to them and has no address any more.
  struct Bare: Codable, Hashable, Sendable {
    let entityId: EntityId
    let name: String
  }

  /// What the owner can pick for one of two.
  enum Share: Hashable, Sendable {
    case address(Handle)
    case person(Bare)

    /// How the Mac is told of it.
    var sent: String {
      switch self {
      case .address(let handle): handle.value
      case .person(let bare): bare.entityId
      }
    }
  }

  let entityId: EntityId
  var name: String
  /// Who they are to the owner.
  var audience: Slug?
  /// The owner has said so. Otherwise a bot takes them for it.
  var audienceConfirmed: Bool
  /// The voice that the owner chose for them alone.
  var voicePin: Slug?
  var handles: [Handle]
  /// Another text as soon as anything of them changes. A Mac of before does not send it.
  var state: String?
  /// Nil: nobody wrote it down.
  var nameFrom: EntityNameSource?
  /// The name that stands if they are joined to the person who was asked about.
  var joined: EntityJoined?
  /// Nil: each of them has an address.
  var withoutAddress: [Bare]?
  var id: EntityId { entityId }

  var shares: [Share] { handles.map(Share.address) + (withoutAddress ?? []).map(Share.person) }

  /// An address stands in the place of the name.
  fileprivate var addressAsName: Handle? { handles.first { $0.value == name } }
  var isNameless: Bool { addressAsName != nil || nameFrom != .owner && name.contains("@") }
  /// The owner gave each of the two a name, so they are asked which one stands.
  var asksForName: Bool { joined?.because == .bothGiven }

  /// Only for display. A split still offers every address, including the one in the heading.
  var addressesBelowName: [Handle] {
    guard let addressAsName else { return handles }
    return handles.filter { $0 != addressAsName }
  }
}

/// An organisation or a place. The daemon joins and splits people alone, and only people are written to in a voice.
struct KnownOther: Codable, Equatable, Identifiable, Sendable {
  let entityId: EntityId
  let kind: String
  let name: String
  var nameFrom: EntityNameSource?
  var id: EntityId { entityId }
}

struct PeopleAnswer: Codable, Sendable {
  let people: [KnownPerson]
  let others: [KnownOther]
}

/// What the pages say of somebody, and of what an act changes. The rules are those of `daemon/src/memory/people.ts`.
enum PersonWords {
  static func name(_ person: KnownPerson) -> String {
    if let handle = person.addressAsName { return address(handle) }
    return person.name.isEmpty ? "Somebody without a name" : person.name
  }

  static func address(_ handle: KnownPerson.Handle) -> String {
    switch handle.kind {
    case "slack_user": "\(handle.value) on Slack"
    case "slack_conversation": "The Slack talk \(handle.value)"
    default: handle.value
    }
  }

  /// The line below an address: that it has left the address book, else where it comes from. Nil: it is not known.
  static func about(_ handle: KnownPerson.Handle) -> String? {
    if handle.old == true { return "No longer in your address book." }
    return switch handle.from {
    case .owner: "You gave this address."
    case .addressBook: "From your address book."
    case .bot: "A bot has read this address."
    case .message: "From a message."
    case .unknown, nil: nil
    }
  }

  static func share(_ share: KnownPerson.Share) -> String {
    switch share {
    case .address(let handle): address(handle)
    case .person(let bare): bare.name.isEmpty ? "Somebody without a name" : bare.name
    }
  }

  static func about(_ share: KnownPerson.Share) -> String? {
    switch share {
    case .address(let handle): about(handle)
    case .person: "No address any more."
    }
  }

  /// Where only a word can stand beside it.
  static func marked(_ handle: KnownPerson.Handle) -> String {
    address(handle) + (handle.old == true ? " (no longer in your address book)" : "")
  }

  /// The line below a name in a list.
  static func line(_ person: KnownPerson) -> String {
    let addresses = person.addressesBelowName
    guard let first = addresses.first else {
      return person.handles.isEmpty ? "No address yet" : "No name yet"
    }
    let more = addresses.count - 1
    return address(first) + (more > 0 ? " and \(more) more" : "")
  }

  static func kind(_ person: KnownPerson) -> String {
    kind(person.audience, isConfirmed: person.audienceConfirmed)
  }

  /// Below the choice of their voice: when another one is used all the same (`daemon/src/voices/resolve.ts`).
  static func voice(_ person: KnownPerson, defaultVoice: String?) -> String {
    if person.voicePin != nil {
      return
        "One conversation can have a choice of its own. A message to several people takes the most formal of their voices."
    }
    if person.audience != nil { return "The usual voice goes with who they are to you." }
    guard let defaultVoice else { return "It is known once you say who they are to you." }
    return "That is “\(defaultVoice)”, until it is known who they are to you."
  }

  private static func kind(_ audience: Slug?, isConfirmed: Bool) -> String {
    guard let audience else { return "You have not said who they are to you." }
    let one = AudienceWords.one(audience)
    return isConfirmed ? "You said they are \(one)." : "They seem to be \(one)."
  }

  /// Where the name comes from.
  static func source(_ person: KnownPerson) -> String {
    guard person.isNameless else { return source(person.nameFrom) }
    // The address stands in the heading, and in no row that could say it.
    let about = person.addressAsName.flatMap(about).map { " " + $0 } ?? ""
    return "There is no name yet, only an address." + about
  }

  private static func source(_ from: EntityNameSource?) -> String {
    switch from {
    case .owner: "You gave this name."
    case .addressBook: "The name comes from your address book."
    case .bot: "A bot has read this name."
    case .message: "The name comes from a message."
    case .unknown, nil: "Where the name comes from is not known."
    }
  }

  static func line(_ other: KnownOther) -> String {
    let kind =
      switch other.kind {
      case "org": "Organisation. "
      case "place": "Place. "
      default: ""
      }
    return kind + source(other.nameFrom)
  }

  /// What `into` is after `from` was added to them. Both stand above these lines, so only what follows is said.
  static func afterJoining(
    _ into: KnownPerson, _ from: KnownPerson, defaultVoice: Slug?, voice: (Slug) -> String
  ) -> [String] {
    [nameAfter(into, from), addressesAfter(into, from)].compactMap(\.self)
      + kindAfter(into, from, defaultVoice: defaultVoice, voice: voice)
      + ["You can make them two again later."]
  }

  /// The daemon says which of the two names stands, by the rule that its merge follows.
  private static func nameAfter(_ into: KnownPerson, _ from: KnownPerson) -> String? {
    if into.name == from.name || from.asksForName { return nil }
    guard let joined = from.joined, [into.name, from.name].contains(joined.name) else {
      return "Which of the two names stays is not known."
    }
    let isTheirs = joined.name == from.name
    let (kept, other) = isTheirs ? (from, into) : (into, from)
    if kept.addressAsName != nil {
      let position = isTheirs ? "second" : "first"
      let stays = "The address at the top of the \(position) entry stays as the name."
      return joined.because == .address ? stays : stays + " " + reason(joined.because, kept, other)
    }
    if joined.because == .source, kept.nameFrom == .owner, let source = noun(other.nameFrom) {
      return "\(name(kept)) stays because you gave this name. The other name comes from \(source)."
    }
    return "They are called \(name(kept)). \(reason(joined.because, kept, other))"
  }

  private static func reason(
    _ because: EntityJoined.Because, _ kept: KnownPerson, _ other: KnownPerson
  ) -> String {
    let (mine, theirs) = (noun(kept.nameFrom), noun(other.nameFrom))
    switch because {
    case .address:
      return kept.isNameless
        ? "Both names are only addresses." : "The other name is only an address."
    case .first:
      guard let mine else {
        return "Where the two names come from is not known, so the first one stays."
      }
      return "Both names come from \(mine), so the first one stays."
    case .source:
      switch (mine, theirs) {
      case (let mine?, let theirs?):
        return "This name comes from \(mine), and that counts for more than \(theirs)."
      case (let mine?, nil):
        return "This name comes from \(mine), and where the other one comes from is not known."
      case (nil, let theirs?):
        return "Where it comes from is not known, and the other one comes from \(theirs)."
      case (nil, nil): return "Where the two names come from is not known."
      }
    // The page asks instead.
    case .bothGiven: return "You gave both names."
    case .unknown: return "Why it is this one is not known."
    }
  }

  private static func noun(_ from: EntityNameSource?) -> String? {
    switch from {
    case .owner: "your own word"
    case .addressBook: "your address book"
    case .bot: "what a bot has read"
    case .message: "a message"
    case .unknown, nil: nil
    }
  }

  private static func addressesAfter(_ into: KnownPerson, _ from: KnownPerson) -> String? {
    // The same address can have come to each of the two in another way.
    let count = Set((into.handles + from.handles).map { [$0.kind, $0.value, $0.accountId] }).count
    if count == 2 { return "Both addresses are theirs." }
    return count > 2 ? "All \(count) addresses are theirs." : nil
  }

  private static func kindAfter(
    _ into: KnownPerson, _ from: KnownPerson, defaultVoice: Slug?, voice: (Slug) -> String
  ) -> [String] {
    let both = [into, from]
    let said = both.compactMap { $0.audienceConfirmed ? $0.audience : nil }
    let pins = both.compactMap(\.voicePin)
    let areTwoKinds = Set(said).count > 1
    let areTwoVoices = Set(pins).count > 1
    if areTwoKinds || areTwoVoices {
      var lines: [String] = []
      if areTwoKinds {
        let kinds = said.map(AudienceWords.name)
        lines.append("Joining clears both relationships (“\(kinds[0])” and “\(kinds[1])”).")
      } else if let one = said.first {
        lines.append("Joining clears the relationship “\(AudienceWords.name(one))”.")
      } else if (into.audience ?? from.audience) != nil {
        lines.append("Joining clears the suggested relationship.")
      }
      if areTwoVoices {
        lines.append(
          "Both voice choices will be cleared (“\(voice(pins[0]))” and “\(voice(pins[1]))”).")
      } else if let pin = pins.first {
        lines.append("Your voice choice, “\(voice(pin))”, will be cleared.")
      }
      if let defaultVoice {
        lines.append("After that your bots usually write to them in “\(voice(defaultVoice))”.")
      } else {
        lines.append("After that your bots usually write to them in the default voice.")
      }
      // The question names an address.
      if !(into.handles + from.handles).isEmpty {
        lines.append("Your bots may ask who this person is to you.")
      }
      return lines
    }
    var lines: [String] = []
    if let one = said.first {
      lines.append("They are \(AudienceWords.one(one)), as you said.")
    } else if let one = into.audience ?? from.audience {
      lines.append("They seem to be \(AudienceWords.one(one)).")
    }
    if let pin = pins.first { lines.append("The voice you chose, “\(voice(pin))”, stays.") }
    return lines
  }

  /// What each of the two has after it, as the Mac has worked it out. Nil: it is one of before, and nothing is promised.
  static func afterSplitting(
    _ parts: EntityParts?, useFormerName: Bool = false, voice: (Slug) -> String
  ) -> [String] {
    let apart = "Your bots keep the two apart from then on."
    guard let parts else {
      return ["What each of the two will have, your Mac can say here after an update.", apart]
    }
    return [parts.rest, parts.picked].map { side($0, useFormerName: useFormerName, voice: voice) }
      + [apart]
  }

  private static func side(_ part: EntityPart, useFormerName: Bool, voice: (Slug) -> String)
    -> String
  {
    let handles = part.handles.map {
      KnownPerson.Handle(
        kind: $0.kind, value: $0.value, accountId: $0.accountId, from: $0.from, old: $0.old)
    }
    let chosen = useFormerName ? part.formerName ?? part.name : part.name
    let name = chosen.isEmpty ? "Somebody without a name" : chosen
    var said: String
    if part.formerName != nil && !useFormerName {
      said = "You’ll find this person under \(name)."
    } else if part.entityId == nil {
      said =
        "\(some(handles)) \(handles.count == 1 ? "goes" : "go") to a new person, also called \(name)."
    } else {
      said = "\(name) has \(some(handles))."
    }
    said += " " + kind(part.audience.value, isConfirmed: part.audienceConfirmed)
    if let pin = part.voicePin.value {
      said += " You chose the voice “\(voice(pin))” for them."
    }
    return part.isUnsure == true ? "\(said) \(unsure)" : said
  }

  private static let unsure =
    "What they were before the two became one was not written down and cannot be given back."

  private static func some(_ handles: [KnownPerson.Handle]) -> String {
    if handles.isEmpty { return "no address" }
    return handles.count > 2
      ? "\(handles.count) addresses" : handles.map(address).formatted(.list(type: .and))
  }
}

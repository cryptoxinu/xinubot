import Foundation
import XinuCards
import XinuProtocol

/// Somebody the bots know in one space, as `GET /entities` sends them.
struct KnownPerson: Decodable, Equatable, Identifiable, Sendable {
  struct Handle: Decodable, Hashable, Sendable {
    let kind: String
    let value: String
    var accountId: String?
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
  var id: EntityId { entityId }
}

struct PeopleAnswer: Decodable, Sendable { let people: [KnownPerson] }

/// What the pages say of somebody, and of what an act changes. The rules are those of `daemon/src/memory/people.ts`.
enum PersonWords {
  static func name(_ person: KnownPerson) -> String {
    person.name.isEmpty ? "Somebody without a name" : person.name
  }

  static func address(_ handle: KnownPerson.Handle) -> String {
    switch handle.kind {
    case "slack_user": "\(handle.value) on Slack"
    case "slack_conversation": "The Slack talk \(handle.value)"
    default: handle.value
    }
  }

  /// The line below a name in a list.
  static func line(_ person: KnownPerson) -> String {
    guard let first = person.handles.first else { return "No address yet" }
    let more = person.handles.count - 1
    return address(first) + (more > 0 ? " and \(more) more" : "")
  }

  static func kind(_ person: KnownPerson) -> String {
    kind(person.audience, isConfirmed: person.audienceConfirmed)
  }

  private static func kind(_ audience: Slug?, isConfirmed: Bool) -> String {
    guard let audience else { return "You have not said who they are to you." }
    let one = AudienceWords.one(audience)
    return isConfirmed ? "You said they are \(one)." : "They seem to be \(one)."
  }

  /// What `into` is after `from` was added to them. Both stand above these lines, so only what follows is said.
  static func afterJoining(
    _ into: KnownPerson, _ from: KnownPerson, voice: (Slug) -> String
  ) -> [String] {
    [nameAfter(into, from), addressesAfter(into, from)].compactMap(\.self)
      + kindAfter(into, from, voice: voice)
      + ["You can make them two again later."]
  }

  /// The app is not told where a name came from, so it says what decides.
  private static func nameAfter(_ into: KnownPerson, _ from: KnownPerson) -> String? {
    if into.name == from.name { return nil }
    if into.name.contains("@") { return "They are called \(name(from))." }
    return
      "They are called \(name(into)). If the name \(name(from)) comes from a better source, such as your address book, it is that one."
  }

  private static func addressesAfter(_ into: KnownPerson, _ from: KnownPerson) -> String? {
    let count = Set(into.handles + from.handles).count
    return count > 1 ? "All \(count) addresses are theirs." : nil
  }

  private static func kindAfter(
    _ into: KnownPerson, _ from: KnownPerson, voice: (Slug) -> String
  ) -> [String] {
    let both = [into, from]
    let said = both.compactMap { $0.audienceConfirmed ? $0.audience : nil }
    let pins = both.compactMap(\.voicePin)
    let areTwoKinds = Set(said).count > 1
    let areTwoVoices = Set(pins).count > 1
    if areTwoKinds || areTwoVoices {
      var lines: [String] = []
      if areTwoKinds {
        let kinds = said.map(AudienceWords.one)
        lines.append(
          "You said one is \(kinds[0]) and the other is \(kinds[1]). Neither holds any more.")
      } else if (into.audience ?? from.audience) != nil {
        lines.append("Who they are to you no longer holds.")
      }
      if areTwoVoices {
        lines.append("Each has a voice of their own, and neither is kept.")
      } else if let pin = pins.first {
        lines.append("The voice \(voice(pin)) is no longer theirs.")
      }
      // The question names an address.
      if !(into.handles + from.handles).isEmpty {
        lines.append("You are asked again who they are.")
      }
      return lines
    }
    var lines: [String] = []
    if let one = said.first {
      lines.append("They are \(AudienceWords.one(one)), as you said.")
    } else if let one = into.audience ?? from.audience {
      lines.append("They seem to be \(AudienceWords.one(one)).")
    }
    if let pin = pins.first { lines.append("Your bots write to them in the voice \(voice(pin)).") }
    return lines
  }

  /// What each of the two has after it, as the Mac has worked it out. Nil: it is one of before, and nothing is promised.
  static func afterSplitting(_ parts: EntityParts?, voice: (Slug) -> String) -> [String] {
    let apart = "Your bots keep the two apart from then on."
    guard let parts else {
      return ["What each of the two will have, your Mac can say here after an update.", apart]
    }
    return [side(parts.rest, voice: voice), side(parts.picked, voice: voice), apart]
  }

  private static func side(_ part: EntityPart, voice: (Slug) -> String) -> String {
    let handles = part.handles.map {
      KnownPerson.Handle(kind: $0.kind, value: $0.value, accountId: $0.accountId)
    }
    let name = part.name.isEmpty ? "Somebody without a name" : part.name
    var said =
      part.entityId == nil
      ? "\(some(handles)) \(handles.count == 1 ? "goes" : "go") to a new person, also called \(name)."
      : "\(name) has \(some(handles))."
    said += " " + kind(part.audience.value, isConfirmed: part.audienceConfirmed)
    if let pin = part.voicePin.value { said += " Their voice is \(voice(pin))." }
    return said
  }

  private static func some(_ handles: [KnownPerson.Handle]) -> String {
    handles.count > 2
      ? "\(handles.count) addresses" : handles.map(address).formatted(.list(type: .and))
  }
}

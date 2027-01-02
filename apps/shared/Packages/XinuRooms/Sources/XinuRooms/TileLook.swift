import Foundation
import Look
import XinuProtocol

/// Everything one tile says, worked out before it is drawn. It has five looks and no others.
public struct TileLook: Identifiable, Equatable, Sendable {
  public let id: PartId
  let name: String
  let room: String?
  let symbol: String
  /// `silent`: it does not answer, or what it said is old. `unknown`: it did not confirm what makes it
  /// safer, or does not say how it is.
  let look: KindDisc.Look
  /// Something is on its way: the ring.
  let isWaiting: Bool
  /// The colour of a lamp that is on.
  var light: LampLight?
  let line: String
  let spokenLine: String
  /// A tap switches it. Otherwise a tap opens it.
  let switches: Bool
  /// `line` says for a moment that something did not happen.
  var isNote = false
  /// `line` has the name in it already.
  var names = false

  /// It has the sign for what does not answer before its line. Old words of a thing that did answer have none.
  var isSilent: Bool { look == .silent && line.hasPrefix("No answer") }

  /// "Big lamp. On, 62 percent. Living room."
  var spoken: String { [name, spokenLine, room].compactMap(\.self).joined(separator: ". ") }
}

extension TileLook {
  init(
    _ part: HousePart, room: String?, with others: [String] = [], doing: HouseSetting?,
    note: RoomsModel.Note?, time: HouseTime
  ) {
    // What is asked of a lamp that has no word on how it is, is on its way like any other wish.
    let isAsked = doing != nil && part.isBlank && !part.isWatched
    let isUnknown = part.reach == .unconfirmed || (part.answers && part.isBlank)
    look =
      isUnknown
      ? (isAsked ? .off : .unknown)
      : !part.answers ? .silent : HouseSum.isOn(part) ? .on : .off
    // What is not known has no ring: nothing is on its way there that anybody waits for.
    isWaiting = doing != nil && look != .unknown
    line =
      if let note {
        Self.words(note, part)
      } else if let doing, look != .unknown {
        HouseWords.doing(doing)
      } else {
        switch part.reach {
        case .noAnswer: "No answer since \(time.words(part.since))"
        case .away: "Out of reach"
        case .unconfirmed: "Not known since \(time.words(part.since))"
        case .ok, .sleeping: HouseWords.state(part, with: others)
        // Something on the way to it is gone, or was a moment ago. Of a word that this app does not know yet, less is said.
        case .lost, .unknown:
          HouseWords.was(part).map { "\($0) \(time.at(part.since))" } ?? "Not known yet"
        }
      }
    id = part.id
    name = part.name
    self.room = room
    symbol = look == .unknown ? HouseIcon.unknown : HouseIcon.symbol(part)
    light = look == .on && doing == nil ? LampLight(part) : nil
    spokenLine = Self.aloud(line)
    switches = part.answers && part.flip != nil
    isNote = note != nil
    names = note != nil && line.contains(part.name)
  }

  /// A thing that a card names and that is not in the house any more, as it was when the card was written.
  public init(_ part: HouseCardPart, time: HouseTime = HouseTime(now: .now)) {
    id = part.id
    name = part.name
    room = part.room
    symbol = HouseIcon.symbol(part)
    look = .off
    isWaiting = false
    line = HouseWords.was(part, time) ?? part.room ?? ""
    spokenLine = Self.aloud(line)
    switches = false
  }

  private static func words(_ note: RoomsModel.Note, _ part: HousePart) -> String {
    switch note {
    case .notSent: "Not sent: no way to the server."
    case .noWord: "Not known whether it was done."
    case .didNotAnswer(let words): words ?? "Did not answer"
    case .didNotConfirm: "Did not confirm"
    case .isSilent: "\(part.name) did not answer."
    case .refused(let words): words ?? "Not done"
    case .done(let words): words
    }
  }

  private static func aloud(_ line: String) -> String {
    line.replacing(" · ", with: ", ").replacing("%", with: " percent")
      .replacing("°", with: " degrees")
  }
}

extension LampLight {
  var setting: HouseSetting {
    switch self {
    case .white(let kelvin): HouseSetting(ability: .white, value: .integer(Int64(kelvin)))
    case .colour(let hue, let saturation):
      HouseSetting(
        ability: .colour,
        value: .object(["hue": .integer(Int64(hue)), "saturation": .integer(Int64(saturation))]))
    }
  }

  /// The colour a lamp has told. Nil for one that has none.
  init?(_ part: HousePart) {
    // A lamp has one of the two at a time, and the newer word says which.
    let (colour, white) = (
      part.state.first { $0.ability == .colour }, part.state.first { $0.ability == .white }
    )
    if let colour, let hue = colour.value.fields["hue"]?.whole,
      let saturation = colour.value.fields["saturation"]?.whole,
      colour.at >= white?.at ?? .min
    {
      self = .colour(hue: hue, saturation: saturation)
    } else if let kelvin = white?.value.whole {
      self = .white(kelvin: kelvin)
    } else {
      return nil
    }
  }
}

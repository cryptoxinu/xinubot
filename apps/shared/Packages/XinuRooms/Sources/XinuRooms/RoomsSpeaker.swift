import Look
import SwiftUI
import XinuCompat
import XinuProtocol

/// A speaker, held: what plays, how loud it is, and which rooms play the same. A control stands there only for what the
/// speaker says that it can do.
struct SpeakerControls: View {
  let model: RoomsModel
  let part: HousePart

  var body: some View {
    VStack(spacing: Space.page) {
      if part.isPlaying, let title = HouseWords.title(of: part) { playing(title) }
      if part.sound["muted"]?.isTrue == true {
        Text("Muted").font(Letters.second).foregroundStyle(Tint.text2)
      }
      if let volume = part.volume {
        LevelBar(
          volume: model.doing(part.id)?.value.fields["volume"]?.whole ?? volume, id: "part.level"
        ) { model.setVolume(part, $0) }
      } else {
        let look = model.look(of: part)
        KindDisc(look.symbol, look.look, isWaiting: look.isWaiting, place: .sheet)
      }
      acts
      if !others.isEmpty { rooms }
      limit
    }
  }

  private func playing(_ title: String) -> some View {
    VStack(spacing: 0) {
      Text(verbatim: title).font(Letters.note.medium).foregroundStyle(Tint.ink)
      if let by = part.sound["by"]?.word, !by.isEmpty {
        Text(verbatim: by).font(Letters.second).foregroundStyle(Tint.text2)
      }
    }
    .multilineTextAlignment(.center).fixedSize(horizontal: false, vertical: true)
    .accessibilityElement(children: .combine).accessibilityIdentifier("speaker.plays")
  }

  // MARK: What it does

  private var buttonRows: Sentence {
    if Compat.isPhone {
      Sentence(gap: Space.m, between: Space.m, alignment: .center)
    } else {
      Sentence(gap: Space.s, between: Space.s, alignment: .center)
    }
  }

  private var acts: some View {
    buttonRows {
      if let flip = part.flip { act(flip, .main, id: "part.flip") }
      // A station has no next title.
      if part.plays(.next), !part.isRadio { act(Self.next, .pale, id: "speaker.next") }
      if part.plays(.radio), !(part.isRadio && part.isPlaying) {
        act(Self.radio, .pale, id: "speaker.radio")
      }
    }
  }

  @ViewBuilder private func act(_ setting: HouseSetting, _ kind: PillKind, id: String) -> some View
  {
    if let words = HouseWords.act(setting) {
      Pill(LocalizedStringKey(words), kind, id: id) { model.act(part.id, setting) }
    }
  }

  private static let next = HouseSetting(ability: .media, value: .string("next"))
  private static let radio = HouseSetting(ability: .media, value: .string("radio"))

  // MARK: Rooms that play the same

  private var others: [HousePart] { model.speakers(beside: part) }

  private var rooms: some View {
    VStack(spacing: Space.s) {
      Text("Plays together with").font(Letters.second).foregroundStyle(Tint.text2)
        .accessibilityAddTraits(.isHeader)
      buttonRows {
        ForEach(others, id: \.id) { other in
          let isWith = model.plays(other, with: part)
          Pill(.pale, size: .small, id: "speaker.with.\(other.name)") {
            model.join(other, part, !isWith)
          } words: {
            PillWords(
              title: Text(verbatim: model.shortName(other)), symbol: isWith ? "checkmark" : nil)
          }
          .accessibilityAddTraits(isWith ? .isSelected : [])
        }
      }
      // What another room did not do is said here, for its own tile is behind this sheet.
      ForEach(others.map { model.look(of: $0) }.filter(\.isNote)) { look in
        Text(verbatim: look.names ? look.line : "\(look.name): \(look.line)")
          .font(Letters.small).foregroundStyle(Tint.text2).multilineTextAlignment(.center)
      }
    }
  }

  // MARK: How loud it may be

  private var limit: some View {
    Sentence(between: Space.s, alignment: .center) {
      Text("By itself, never louder than").font(Letters.note).foregroundStyle(Tint.ink)
        .multilineTextAlignment(.center)
      InlinePill(Percent.words(part.loudest), id: "speaker.loudest") {
        ForEach(Self.limits, id: \.self) { most in
          Button {
            model.setLoudest(part.id, most)
          } label: {
            Text(verbatim: Percent.words(most))
          }
        }
      }
      .fixedSize()
    }
  }

  private static let limits = Array(stride(from: 20, through: 100, by: 10))
}

extension RoomsModel {
  /// The speakers that play the same as this one now.
  func together(with part: HousePart) -> [HousePart] {
    part.with.isEmpty ? [] : rooms.flatMap(\.parts).filter { part.with.contains($0.id) }
  }

  /// Those that could play the same, in the order of the rooms.
  func speakers(beside part: HousePart) -> [HousePart] {
    guard part.plays(.together) else { return [] }
    return rooms.flatMap(\.parts).filter { $0.id != part.id && $0.answers && $0.plays(.together) }
  }

  /// By its room, where it is the only speaker there.
  func shortName(_ speaker: HousePart) -> String {
    let there = view?.parts.count { $0.room == speaker.room && $0.kind == .speaker } ?? 0
    return there == 1 ? roomName(of: speaker) ?? speaker.name : speaker.name
  }

  /// What is on its way counts: the room that was touched has its sign at once.
  func plays(_ other: HousePart, with part: HousePart) -> Bool {
    for (one, two) in [(other, part), (part, other)] {
      guard let asked = doing(one.id)?.value else { continue }
      if asked.word == "alone" { return false }
      guard let with = asked.fields["with"] else { continue }
      if with.word == two.id || with.words?.contains(two.id) == true { return true }
      if with.words?.isEmpty == true { return false }
    }
    return part.with.contains(other.id)
  }

  /// The silent one goes to the one that plays, so that touching a room never ends the music in it.
  func join(_ other: HousePart, _ part: HousePart, _ isWith: Bool) {
    guard isWith else {
      return act(other.id, HouseSetting(ability: .media, value: .string("alone")))
    }
    let (who, whom) = other.isPlaying && !part.isPlaying ? (part, other) : (other, part)
    act(who.id, HouseSetting(ability: .media, value: .object(["with": .string(whom.id)])))
  }

  /// The bar ends at the limit. Only a number that the owner says goes above it.
  func setVolume(_ part: HousePart, _ volume: Int) {
    let volume = min(volume, part.loudest)
    act(
      part.id, HouseSetting(ability: .media, value: .object(["volume": .integer(Int64(volume))])))
  }
}

import Foundation
import Look
import SwiftUI
import XinuCards
import XinuProtocol
import XinuStore

/// The owner's words, taken apart at what lies in the vault.
enum OwnerPiece: Equatable {
  case words(String)
  case saved(VaultChip)
  /// Something was there and is gone, or this device does not know what it was.
  case gone(String)

  static func pieces(_ block: TextBlock, _ chips: [VaultChip]) -> [OwnerPiece] {
    // The places count as JavaScript does, in units of UTF-16.
    let text = block.text as NSString
    let places = (block.ranges ?? [])
      .filter { $0.kind == .vault && 0 <= $0.start && $0.start < $0.end && $0.end <= text.length }
      .sorted { $0.start < $1.start }
    var pieces: [OwnerPiece] = []
    var at = 0
    func add(upTo end: Int, isAfterChip: Bool) {
      guard end > at else { return }
      let words = text.substring(with: NSRange(location: at, length: end - at))
      // The chip has a line of its own, so the full stop of its sentence would stand alone.
      let trimmed =
        (isAfterChip ? String(words.drop { !$0.isLetter && !$0.isNumber && isEnd($0) }) : words)
        .trimmingCharacters(in: .whitespacesAndNewlines)
      if !trimmed.isEmpty { pieces.append(.words(trimmed)) }
    }
    for place in places where place.start >= at {
      add(upTo: place.start, isAfterChip: at > 0)
      let standIn = text.substring(
        with: NSRange(location: place.start, length: place.end - place.start))
      pieces.append(
        chips.first { $0.item == place.item }.map(OwnerPiece.saved) ?? .gone(name(standIn)))
      at = place.end
    }
    add(upTo: text.length, isAfterChip: at > 0)
    return pieces
  }

  /// Those of an answer on a card. What stands in the place of a thing has its name.
  static func pieces(ofAnswer answer: String, _ ranges: [TextSpan]) -> [OwnerPiece] {
    let text = answer as NSString
    let chips = ranges.compactMap { place -> VaultChip? in
      guard place.kind == .vault, let item = place.item, 0 <= place.start,
        place.start < place.end, place.end <= text.length
      else { return nil }
      let name = Self.name(
        text.substring(with: NSRange(location: place.start, length: place.end - place.start)))
      return name.isEmpty
        ? nil : VaultChip(item: item, kind: .unknown("saved"), title: name, hint: VaultHint())
    }
    return pieces(TextBlock(text: answer, ranges: ranges), chips)
  }

  private static func isEnd(_ letter: Character) -> Bool {
    letter.isWhitespace || ".,;:!?".contains(letter)
  }

  /// `[vault: Visa ending 1111]` without its brackets.
  private static func name(_ standIn: String) -> String {
    let start = "[vault: "
    guard standIn.hasPrefix(start), standIn.hasSuffix("]") else { return "" }
    let name = String(standIn.dropFirst(start.count).dropLast())
    return name == "removed" ? "" : name
  }
}

extension VaultChip {
  /// "Visa ending 1111".
  var name: String {
    let name = MarkedText.hasMarks(title) || title.isEmpty ? "Something" : title
    guard let ending = hint.ending, !name.hasSuffix(ending) else { return name }
    return "\(name) ending \(ending)"
  }

  /// There are two readings of the value, and the owner has not said yet which one is right.
  var isToCheck: Bool { hint.doubtful == true && hint.edge != nil }

  var symbol: String {
    switch kind {
    case .login: "person.badge.key"
    case .card: "creditcard"
    case .identity: "person.text.rectangle"
    case .bank: "building.columns"
    case .wifi: "wifi"
    case .code: "circle.grid.3x3"
    case .licence: "checkmark.seal"
    case .key: "key"
    case .recovery: "lifepreserver"
    case .note: "note.text"
    case .address: "house"
    case .membership: "person.crop.rectangle"
    case .unknown: "lock"
    }
  }
}

/// The taps on what was saved. All of them need the Mac now, and none waits: the owner looks for the words.
enum VaultAct {
  static func undo(_ item: ItemId, in message: MessageId) -> ActionEffect {
    undo(item, ["messageId": .string(message)])
  }

  static func undo(_ item: ItemId, on card: CardId) -> ActionEffect {
    undo(item, ["cardId": .string(card)])
  }

  private static func undo(_ item: ItemId, _ place: JSONObject) -> ActionEffect {
    .now(Mutation(kind: .other, route: "POST /vault/items/\(item)/put-back", body: place))
  }

  static func forget(_ item: ItemId) -> ActionEffect {
    .now(Mutation(kind: .other, route: "POST /vault/items/\(item)/forget"))
  }

  /// Which of two readings of a value is right. Neither of them is shown, and it can be said again the other way.
  static func read(_ item: ItemId, as reads: VaultHint.Reads, in message: MessageId) -> ActionEffect
  {
    .now(
      Mutation(
        kind: .other, route: "POST /vault/items/\(item)/edge",
        body: ["messageId": .string(message), "reads": .string(reads.rawValue)]))
  }

  static func save(_ message: MessageId) -> ActionEffect {
    .now(
      Mutation(kind: .other, route: "POST /vault/save", body: ["messageId": .string(message)]))
  }
}

/// One text of the owner. What went to the vault is a chip in it.
struct OwnerText: View {
  let block: TextBlock
  let message: MessageRecord?
  let stage: Stage

  var body: some View {
    let pieces = OwnerPiece.pieces(block, message?.chips ?? [])
    if pieces.allSatisfy(\.isWords) {
      Bubble(block.text, from: .owner)
    } else {
      Bubble(from: .owner) {
        SavedPieces(
          pieces: pieces, side: .owner,
          undo: message.map { message in { VaultAct.undo($0, in: message.id) } },
          read: message.map { message in { VaultAct.read($0, as: $1, in: message.id) } }, act: act
        ) { BubbleText($0) }
      }
    }
  }

  private func act(_ effect: ActionEffect) {
    Task { await stage.perform(effect, card: nil) }
  }
}

/// An answer to a question that went to the vault, or a part of it. The card brings the place and the name of each
/// thing, and not its kind.
struct SavedAnswer: View {
  let answer: String
  let ranges: [TextSpan]
  let context: CardContext

  var body: some View {
    let card = context.card.id
    VStack(alignment: .leading, spacing: Space.tight) {
      Text("Your answer").font(Letters.second).foregroundStyle(Tint.text2)
      SavedPieces(
        pieces: OwnerPiece.pieces(ofAnswer: answer, ranges), side: .bot,
        undo: { VaultAct.undo($0, on: card) }, act: context.perform
      ) { Text(verbatim: $0).exactly().font(Letters.message).foregroundStyle(Tint.ink) }
    }
    .accessibilityElement(children: .contain).accessibilityIdentifier("question.saved")
  }
}

/// Words and chips below each other. A tap on a chip offers its way back.
private struct SavedPieces<Said: View>: View {
  let pieces: [OwnerPiece]
  let side: Bubble<BubbleText>.Side
  /// Nil as long as the Mac does not have the words.
  let undo: ((ItemId) -> ActionEffect)?
  /// Nil also where only the names of the things are known, as on a card.
  var read: ((ItemId, VaultHint.Reads) -> ActionEffect)?
  let act: (ActionEffect) -> Void
  @ViewBuilder let words: (String) -> Said

  var body: some View {
    VStack(alignment: .leading, spacing: Space.tight) {
      ForEach(Array(pieces.enumerated()), id: \.offset) { _, piece in
        switch piece {
        case .words(let said): words(said)
        case .saved(let chip): saved(chip)
        case .gone(let name):
          SavedMark("lock", name.isEmpty ? Text("Removed") : Text(verbatim: name), on: side)
        }
      }
    }
    // Without this the name of the message would stand in the place of the chip's.
    .accessibilityElement(children: .contain)
  }

  private func saved(_ chip: VaultChip) -> some View {
    SavedChip(
      SavedMark(
        chip.symbol,
        chip.isToCheck && read != nil
          ? Text("\(chip.name) · Saved, check its end") : Text("\(chip.name) · Saved"), on: side),
      id: "saved.\(chip.kind.rawValue)"
    ) {
      if let read, let edge = chip.hint.edge { readings(of: chip, edge, read) }
      Button {
        act(VaultItemSurface.open(chip.item))
      } label: {
        Text("Open in the vault")
        Text("There you can look at it.")
      }
      if let undo {
        Button {
          act(undo(chip.item))
        } label: {
          Text("Undo save")
          Text("Removes it from the vault and shows it in chat again.")
        }
      }
      Button(role: .destructive) {
        act(VaultAct.forget(chip.item))
      } label: {
        Text("Don’t keep that")
        Text("Deletes it from the vault. The chat shows only that something was here.")
      }
    }
  }
}

extension SavedPieces {
  /// One tap says which reading is right, and the one that holds has a check mark.
  @ViewBuilder private func readings(
    of chip: VaultChip, _ edge: VaultHint.Edge,
    _ read: @escaping (ItemId, VaultHint.Reads) -> ActionEffect
  ) -> some View {
    let isSign = edge == .sign
    Section(isSign ? "Does the sign at its end belong to it?" : "Where does it end?") {
      Button {
        act(read(chip.item, .longer))
      } label: {
        Text(isSign ? "Yes, keep the sign" : "Keep all of it")
        Text(isSign ? "It is a part of the password." : "Everything that left the message.")
        if chip.hint.reads == .longer { Image(systemName: "checkmark") }
      }
      Button {
        act(read(chip.item, .shorter))
      } label: {
        Text(isSign ? "No, leave the sign out" : "Keep the shorter one")
        Text(
          isSign ? "It only ends the sentence." : "Without the words that belong to the sentence.")
        if chip.hint.reads == .shorter { Image(systemName: "checkmark") }
      }
    }
  }
}

extension OwnerPiece {
  fileprivate var isWords: Bool { if case .words = self { true } else { false } }
}

/// What was found in a file, each with its way back.
struct SavedFromFile: View {
  let chips: [VaultChip]
  let context: CardContext

  var body: some View {
    ForEach(chips, id: \.item) { chip in
      Abreast(spacing: Space.s) {
        SavedMark(chip.symbol, Text(verbatim: chip.name), on: .bot)
          .frame(maxWidth: .infinity, alignment: .leading)
        WordButton("Undo", .ink, id: "saved.undo") {
          context.perform(VaultAct.undo(chip.item, on: context.card.id))
        }
        .accessibilityLabel(Text("Undo: \(chip.name)"))
      }
    }
  }
}

import Foundation
import Look
import SwiftUI
import XinuCards
import XinuProtocol

/// An address whose letters can look like those of another one. The marks are those of the daemon
/// (`daemon/src/policy/odd-characters.ts`): alphabets that are mixed or written in code, letters outside a to z, and
/// characters that nobody sees. There is no list of known names behind it, so it says nothing about whose it is.
struct StrangeAddress: Hashable, Identifiable {
  enum Mark: Hashable {
    case mixed, otherLetters, hidden
  }

  /// As it was written: of a site its name, of a person all of it.
  let address: String
  let mark: Mark
  var id: String { address }

  /// Nil when every letter is a plain one.
  init?(_ address: String) {
    let labels = address.split { ".@".contains($0) }
    let isCoded = labels.contains { $0.lowercased().hasPrefix("xn--") }
    let shown = Self.decoded(address)
    guard isCoded || !shown.unicodeScalars.allSatisfy(Self.isPlain) else { return nil }
    self.address = address
    mark =
      if MarkedText.hasMarks(shown) {
        .hidden
      } else if isCoded && shown == address
        || Domain.warnings(shown.replacing("@", with: "."))
          .contains(.mixedScripts)
      {
        .mixed
      } else {
        .otherLetters
      }
  }

  var isPerson: Bool { address.contains("@") }
  /// The letters that stand behind `xn--`.
  var shown: String { Self.decoded(address) }
  /// How it was written, when that is in code.
  var code: String? { shown == address ? nil : address }

  /// For a sentence: what nobody can see has its name there.
  var legible: String {
    MarkedText.pieces(shown).map {
      switch $0 {
      case .mark(let name): "[\(name)]"
      case .plain(let text): text
      }
    }.joined()
  }

  /// With every letter marked that is no plain one.
  var marked: AttributedString {
    MarkedText.pieces(shown).reduce(into: AttributedString()) { all, piece in
      switch piece {
      case .mark(let name): all += Self.warned("[\(name)]")
      case .plain(let text):
        for letter in text {
          let isPlain = letter.unicodeScalars.allSatisfy(Self.isPlain)
          all += isPlain ? AttributedString(String(letter)) : Self.warned(String(letter))
        }
      }
    }
  }

  var why: LocalizedStringResource {
    switch mark {
    case .mixed: "It mixes alphabets, so one of its letters can pass for another."
    case .otherLetters: "It has a letter outside a to z. Such a letter can look like another one."
    case .hidden: "It has characters that nobody can see."
    }
  }

  private static func warned(_ text: String) -> AttributedString {
    var letters = AttributedString(text)
    letters.backgroundColor = Tint.danger
    letters.foregroundColor = Tint.onDanger
    return letters
  }

  private static func isPlain(_ scalar: Unicode.Scalar) -> Bool { (0x20...0x7E) ~= scalar.value }

  private static func decoded(_ address: String) -> String {
    guard let at = address.lastIndex(of: "@") else { return Domain.decoded(address) }
    return address[...at] + Domain.decoded(String(address[address.index(after: at)...]))
  }
}

// MARK: Where one can stand

extension StrangeAddress {
  /// Fields that hold no address, or one of the owner's own.
  private static let noAddress: Set<String> = [
    "title", "subject", "name", "label", "listed", "path", "folder", "calendar", "list", "start",
    "end", "attachments", "account", "from", "signedInAs", "channel",
  ]
  /// In these every word is an address or the name of a site.
  private static let onlyAddresses: Set<String> = [
    "to", "cc", "bcc", "participants", "attendees", "invitees", "host",
  ]
  /// What these get is a command or a request, and an address inside it is where it goes. The text of a mail is not.
  private static func isRequest(_ tool: String) -> Bool {
    tool.hasPrefix("mcp:") || ["shell", "browser", "web_fetch"].contains(tool)
  }

  /// Every one that the owner would agree to with this act.
  static func all(in content: ActionContent, payload: String?) -> [StrangeAddress] {
    let fields = content.target.sorted { $0.key < $1.key }.flatMap { key, value in
      noAddress.contains(key)
        ? [] : strings(value).flatMap { onlyAddresses.contains(key) ? named(in: $0) : all(in: $0) }
    }
    return unique(fields + (isRequest(content.tool) ? payload.map(all(in:)) ?? [] : []))
  }

  /// Where a standing permission would lead.
  static func all(in subject: Subject) -> [StrangeAddress] {
    switch subject {
    case .contact(let contact): unique(named(in: contact.handle))
    case .conversation(let talk): unique((talk.recipients ?? []).flatMap(named))
    case .site(let site): all(in: site.origin)
    case .command(let command): all(in: command.prefix.joined(separator: " "))
    case .people(let people): unique(people.handles.flatMap(named))
    case .recipients(let set): unique(set.handles.flatMap(named))
    case .domain(let domain): unique(named(in: domain.domain))
    case .calendar(let place): unique(place.readers.flatMap(named))
    case .folder, .account, .app, .job, .packages, .errand, .contactsGroup, .wroteFirst: []
    }
  }

  /// Where a form is, where it is typed, whose programs run there and where the terms are read.
  static func all(in record: ErrandRecord) -> [StrangeAddress] {
    let sites = [record.instruction.site] + record.receives + record.scripts.origins
    return unique((sites + record.consents.compactMap(\.link)).flatMap(all(in:)))
  }

  /// In free text a word with a dot can be a file or the end of a sentence. So there only what is a web address or that
  /// of a person counts with any letter, and every other word with a dot when it mixes alphabets or is in code.
  static func all(in text: String) -> [StrangeAddress] {
    let sites = found(/[a-zA-Z][a-zA-Z0-9+.\-]*:\/\/[^\s\/?#"'<>\\]+/, text).compactMap(host)
    let others = found(/[\p{L}\p{N}\p{M}\-]+(?:\.[\p{L}\p{N}\p{M}\-]+)+/, text)
      .compactMap(StrangeAddress.init).filter { $0.mark == .mixed || $0.code != nil }
    return unique(sites.compactMap(StrangeAddress.init) + people(in: text) + others)
  }

  private static func people(in text: String) -> [StrangeAddress] {
    found(/[^\s@<>()\[\]",;:]+@[^\s@<>()\[\]",;:]+/, text).compactMap(StrangeAddress.init)
  }

  /// "Mara Öst <mara@example.com>" has a name of a person, which may have any letter, and an address.
  private static func named(in text: String) -> [StrangeAddress] {
    if text.contains("@") { return people(in: text) }
    if text.contains("://") { return all(in: text) }
    return text.contains(".") ? [StrangeAddress(text)].compactMap(\.self) : []
  }

  /// `https://user@shop.example:443` leads to shop.example.
  private static func host(_ address: String) -> String? {
    address.split(separator: "://", maxSplits: 1).last?.split(separator: "@").last?
      .split(separator: ":").first.map(String.init)
  }

  private static func found(_ words: Regex<Substring>, _ text: String) -> [String] {
    // By its single signs: a hidden one would else be part of the letter before it.
    text.matches(of: words.matchingSemantics(.unicodeScalar)).map { String($0.output) }
  }

  private static func strings(_ value: JSONValue) -> [String] {
    switch value {
    case .string(let text): [text]
    case .array(let list): list.flatMap(strings)
    case .object(let fields): fields.sorted { $0.key < $1.key }.flatMap { strings($0.value) }
    default: []
    }
  }

  private static func unique(_ all: [StrangeAddress]) -> [StrangeAddress] {
    // `a@b.example` is a word with a dot too, so its second half would come once more by itself.
    let people = all.filter(\.isPerson).map(\.address)
    var seen: Set<String> = []
    return all.filter { one in
      (one.isPerson || !people.contains { $0.hasSuffix("@" + one.address) })
        && seen.insert(one.address).inserted
    }
  }
}

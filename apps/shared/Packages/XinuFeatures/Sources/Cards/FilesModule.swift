import Look
import SwiftUI
import XinuCards
import XinuProtocol

/// What a search for a file has found. Nothing of a file is opened or drawn before the owner taps it, so its kind has a
/// sign and no small picture. Each name was given by whoever made the file, and is shown as it is.
public enum FilesModule: CardModule {
  public static let kind = CardKind.files

  public static func model(_ card: CardRecord) throws -> FilesCard {
    guard case .files(let body) = card.body else { throw WrongBody() }
    return body
  }

  public static func actions(_ model: FilesCard, _ status: CardStatus) -> [CardAction] {
    guard status.state == .open, model.chosen == nil else { return [] }
    var extra: [CardAction] = []
    if model.looked.contains(where: {
      ($0.state == .offline || $0.state == .timedOut) && $0.mac != nil && $0.waiting != true
    }) {
      extra.append(
        CardAction(
          id: "look_when_on", title: "Look there when it is on",
          effect: .answer(CardAnswerBody(action: "look_when_on"))))
    }
    if model.looked.contains(where: { $0.state == .notAllowedYet }) {
      extra.append(
        CardAction(id: "no_mac", title: "No", effect: .answer(CardAnswerBody(action: "no_mac"))))
    }
    guard !model.candidates.isEmpty else {
      if model.looked.contains(where: { $0.waiting == true }) {
        extra.append(
          CardAction(
            id: "none", title: "Stop waiting", effect: .answer(CardAnswerBody(action: "none"))))
      }
      return extra
    }
    func pick(_ id: String, _ name: String, _ facts: String) -> CardAction {
      CardAction(
        id: "pick.\(id)", title: "\(shown(name))\n\(facts)", style: .choice,
        effect: .answer(CardAnswerBody(action: "pick", ["candidate": .string(id)])))
    }
    let files = model.candidates.flatMap { file in
      [pick(file.id, file.name, facts(file))]
        + file.versions.map { pick($0.id, $0.name, "Another version · \(facts($0))") }
    }
    let more = CardAction(
      id: "more", title: model.more == 1 ? "Show 1 more" : "Show \(model.more) more",
      effect: .answer(CardAnswerBody(action: "more")))
    let none = CardAction(
      id: "none", title: "None of these", effect: .answer(CardAnswerBody(action: "none")))
    return files + (model.more > 0 ? [more] : []) + [none] + extra
  }

  public static func row(_ model: FilesCard, _ context: CardContext) -> some View {
    FilesView(card: model, status: context.status)
  }

  public static func detail(_ model: FilesCard, _ context: CardContext) -> some View {
    row(model, context)
  }

  static func shown(_ name: String) -> String { name.isEmpty ? "A file without a name" : name }

  static func title(_ card: FilesCard) -> String {
    if card.candidates.isEmpty && card.looked.contains(where: { $0.waiting == true }) {
      return "Waiting to look for “\(card.request)”"
    }
    if card.candidates.isEmpty { return "I did not find “\(card.request)”" }
    if card.draft != nil { return "Which file shall I attach?" }
    return card.waits == true ? "Which file is it?" : "Files for “\(card.request)”"
  }

  /// Which draft the chosen file goes into.
  static func goal(_ card: FilesCard) -> String? {
    guard let draft = card.draft, !card.candidates.isEmpty else { return nil }
    let subject = draft.subject.flatMap { $0.isEmpty ? nil : "Your draft “\($0)”" } ?? "Your draft"
    return draft.accountName.map { "\(subject), from \($0)" } ?? subject
  }
  /// Everybody to whom that draft goes, with one line for each way they get it. A hidden copy has a line of its own.
  static func people(_ card: FilesCard) -> [String] {
    guard let draft = card.draft, !card.candidates.isEmpty else { return [] }
    func named(_ people: [RecipientName]) -> String {
      people.map { person in person.name.map { "\($0) (\(person.handle))" } ?? person.handle }
        .formatted(.list(type: .and))
    }
    let copies = draft.recipients.filter { $0.kind == .cc }
    let hidden = draft.recipients.filter { $0.kind == .bcc }
    let others = draft.recipients.filter { $0.kind != .cc && $0.kind != .bcc }
    let lines = [("To", others), ("Copy to", copies), ("Hidden copy to", hidden)]
      .filter { !$0.1.isEmpty }.map { "\($0.0): \(named($0.1))" }
    guard draft.more > 0 else { return lines }
    return lines + [draft.more == 1 ? "And 1 other" : "And \(draft.more) others"]
  }

  static func facts(_ file: FileCandidate) -> String {
    let words: [String?] = [
      file.place, day(file.changedAt), size(file.size),
      file.sharedBy.map { "shared by \($0)" },
      file.notDownloaded == true ? "not downloaded yet" : nil,
      why(file),
    ]
    return words.compactMap(\.self).joined(separator: " · ")
  }
  static func facts(_ version: FileVersion) -> String {
    let words: [String?] = [version.place, day(version.changedAt), size(version.size)]
    return words.compactMap(\.self).joined(separator: " · ")
  }
  private static func day(_ at: Millis) -> String? {
    at > 0 ? Date(millis: at).formatted(date: .abbreviated, time: .omitted) : nil
  }
  private static func size(_ bytes: Int) -> String? {
    bytes > 0 ? Int64(bytes).formatted(.byteCount(style: .file)) : nil
  }
  /// The reason that says the most, in a few words.
  private static func why(_ file: FileCandidate) -> String? {
    if let chosen = file.chosenAt.flatMap(day) { return "the one you chose on \(chosen)" }
    if file.why.contains(.name) { return "by its name" }
    if file.why.contains(.content) { return "by what is in it" }
    if file.why.contains(.who) { return "by who sent it" }
    return nil
  }

  static func symbol(_ kind: FileCandidate.Kind) -> String {
    switch kind {
    case .pdf, .document: "doc.text"
    case .sheet: "tablecells"
    case .slides: "rectangle.on.rectangle"
    case .picture: "photo"
    case .scan: "doc.viewfinder"
    case .archive: "archivebox"
    default: "doc"
    }
  }

  /// The places that were searched, in one line.
  static func searched(_ card: FilesCard) -> String? {
    let names = card.looked.filter { $0.state == .searched }.map { place in
      let how = [
        place.namesOnly == true ? "by name only" : nil, place.cut == true ? "not all of it" : nil,
      ].compactMap(\.self)
      return how.isEmpty ? place.label : "\(place.label) (\(how.joined(separator: ", ")))"
    }
    return names.isEmpty ? nil : "I looked in \(names.formatted(.list(type: .and)))."
  }

  /// What could not be found by what is in it, for each place where that is so.
  static func limits(_ card: FilesCard) -> [String] {
    card.looked.compactMap { place in
      let words = (place.limits ?? []).compactMap(limit)
      guard place.state == .searched, !words.isEmpty else { return nil }
      return "\(place.label): \(words.formatted(.list(type: .and)))."
    }
  }
  private static func limit(_ limit: LookedLimit) -> String? {
    switch limit {
    case .partsByName: "some folders by name only"
    case .scans: "pages and pictures without text by name only"
    case .archives: "nothing inside archives"
    case .notDownloaded: "files that are not downloaded by name only"
    case .withheld: "one folder is closed to me by the system"
    case .pickedOnly: "no other file there can be found"
    default: nil
    }
  }

  /// Each place that did not answer, with why: none is passed over in silence.
  static func silent(_ card: FilesCard) -> [String] {
    card.looked.filter { $0.state != .searched }.map(silence)
  }
  private static func silence(_ place: LookedPlace) -> String {
    if place.state == .offline, place.mac != nil {
      let since =
        place.seenAt.flatMap {
          $0 > 0
            ? " since " + Date(millis: $0).formatted(date: .abbreviated, time: .shortened) : nil
        } ?? ""
      return "\(place.label) has been offline\(since)."
        + (place.waiting == true ? " I’ll look when it comes back." : "")
    }
    return switch place.state {
    case .notAllowedYet: "I may not look on \(place.label). Choose folders on that Mac."
    case .offline: "\(place.label) could not be reached."
    case .noPermission: "I may not look in \(place.label)."
    case .needsSignIn: "\(place.label) needs you to sign in again."
    case .notCovered: "\(place.label) cannot be searched."
    case .timedOut:
      "\(place.label) did not answer in time."
        + (place.waiting == true ? " I’ll try again when it reconnects." : "")
    default: "\(place.label) was not searched."
    }
  }
}

private struct FilesView: View {
  let card: FilesCard
  let status: CardStatus

  var body: some View {
    VStack(alignment: .leading, spacing: Space.m) {
      Text(MarkedText.attributed(FilesModule.title(card))).exactly()
        .font(Letters.message.semibold).fixedSize(horizontal: false, vertical: true)
      if let goal = FilesModule.goal(card) {
        NoteLine(symbol: "paperclip", text: Text(MarkedText.attributed(goal)).exactly())
      }
      ForEach(Array(FilesModule.people(card).enumerated()), id: \.offset) { _, line in
        NoteLine(symbol: "person", text: Text(MarkedText.attributed(line)).exactly())
      }
      if let problem = card.problem, card.chosen == nil {
        NoteLine(symbol: "exclamationmark.circle", text: Text(verbatim: problem), tint: Tint.ink)
      }
      if let (symbol, name) = chosen {
        TileRow(
          symbol, title: Text(MarkedText.attributed(FilesModule.shown(name))).exactly(),
          line: status.state == .open ? Text("Getting it…") : Text("You chose this one"))
      }
      if let line = FilesModule.searched(card) {
        NoteLine(symbol: "magnifyingglass", text: Text(MarkedText.attributed(line)).exactly())
      }
      ForEach(Array(FilesModule.limits(card).enumerated()), id: \.offset) { _, line in
        NoteLine(symbol: "info.circle", text: Text(MarkedText.attributed(line)).exactly())
      }
      ForEach(Array(FilesModule.silent(card).enumerated()), id: \.offset) { _, line in
        NoteLine(symbol: "minus.circle", text: Text(MarkedText.attributed(line)).exactly())
      }
      if status.state == .open, card.chosen == nil {
        ForEach(card.looked.filter { $0.state == .notAllowedYet }.compactMap(\.mac), id: \.self) {
          id in
          MacFileSwitch(offer: id)
        }
      }
    }
  }

  private var chosen: (symbol: String, name: String)? {
    guard let id = card.chosen else { return nil }
    for file in card.candidates {
      if file.id == id { return (FilesModule.symbol(file.kind), file.name) }
      if let version = file.versions.first(where: { $0.id == id }) {
        return (FilesModule.symbol(file.kind), version.name)
      }
    }
    return nil
  }
}

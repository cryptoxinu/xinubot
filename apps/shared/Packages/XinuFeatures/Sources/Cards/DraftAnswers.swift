import SwiftUI
import XinuCards
import XinuProtocol
import XinuVerify

/// What the owner can say about a draft with one tap: who somebody is, and whether two addresses are one person. Code
/// has picked an answer already, so nothing waits for either.
extension DraftModule.Model {
  /// The first reader whose kind the owner has not confirmed. Nil where there is nothing to say.
  var reader: Reader? {
    guard isEditable, let asked = draft.audience, !asked.choices.isEmpty else { return nil }
    return Reader(
      who: asked.name ?? asked.handle,
      kinds: asked.choices.map { .init(slug: $0, isTaken: $0 == asked.taken) }, asked: asked)
  }

  /// Whether a new address belongs to somebody whom the owner knows.
  var twin: Twin? {
    guard isEditable, let same = draft.samePerson else { return nil }
    return Twin(same: same)
  }

  struct Reader: Equatable {
    struct Kind: Equatable, Identifiable {
      let slug: String
      /// What the draft was written for.
      let isTaken: Bool
      var id: String { slug }
      var title: String { Words.space(slug.replacingOccurrences(of: "_", with: " ")) }
    }
    enum Scope: String, CaseIterable { case person, thread }

    let who: String
    let kinds: [Kind]
    fileprivate let asked: DraftAudience

    /// `person` holds from now on for them, `thread` for this conversation alone.
    func answer(_ kind: String, for scope: Scope) -> CardAnswerBody {
      var fields: JSONObject = [
        "audience": .string(kind), "scope": .string(scope.rawValue),
      ]
      if scope == .person {
        if let entity = asked.entity {
          fields["entity"] = .string(entity)
        } else {
          fields["handle"] = .string(asked.handle)
        }
      }
      return CardAnswerBody(action: "audience", fields)
    }
  }

  struct Twin: Equatable {
    fileprivate let same: SamePerson

    /// Of somebody without an address there is only the name to go by.
    var question: String {
      same.known.isEmpty
        ? "Is \(same.handle) the \(same.name) you know?"
        : "Is \(same.handle) the same person as \(same.name), \(same.known)?"
    }
    /// The only answer that joins the two. Without it they stay apart.
    var answer: CardAnswerBody { said("join") }
    /// They are two, and nobody asks it of this address again.
    var apart: CardAnswerBody { said("apart") }

    private func said(_ action: String) -> CardAnswerBody {
      CardAnswerBody(
        action: action, ["handle": .string(same.handle), "entity": .string(same.entity)])
    }
  }
}

/// What the owner has typed into a draft, and what the card held when they began. A rewrite by the bot raises the
/// revision while they type: then a field that they have not touched follows the card, and one that they have stays.
/// Files are only taken out here: one that the bot adds meanwhile is there like the others.
struct DraftTyping: Equatable {
  struct Fields: Equatable, Codable {
    var text: String
    var subject: String
    var to: String
    var copies: String
    /// Those of whom the others do not read.
    var hidden: String
    var withSignature: Bool
    /// The files of the card that the owner took out.
    var without: [SignedAttachment] = []

    init(_ draft: DraftCard) {
      let target = Addressed(draft.target)
      text = draft.text
      subject = target.subject ?? ""
      to = target.to.joined(separator: ", ")
      copies = target.copies.joined(separator: ", ")
      hidden = target.hidden.joined(separator: ", ")
      withSignature = draft.withSignature
    }
  }

  /// `files`: those of the card then, as a file that is there no more can have been taken out by saving this.
  private struct Kept: Codable {
    var submitted: Submission?
    var now: Fields
    var card: Fields
    var files: [SignedAttachment]
  }

  private struct Submission: Codable, Equatable {
    var rev: Int
    var to: String
    var copies: String
    var hidden: String
    var xText: String?
    var previousRefusal: String?
    var retried: Bool?
  }

  private var submitted: Submission?
  private var revision: Int
  let isX: Bool

  mutating func submitting(rev: Int, after refusal: String? = nil) {
    // Save the same bytes as the daemon. Trimming alone need not produce a new card.
    if isX {
      now.text = cutEnds(now.text)
      guard !now.text.isEmpty, !sameText(now.text, card.text) || !now.without.isEmpty
      else { return }
      // The first save may already have left the outbox. Keep its words until the card arrives.
      if submitted?.rev == rev, submitted?.xText != nil {
        submitted?.retried = true
        return
      }
    }
    // A spelling change alone produces no new revision on the daemon.
    for field in [\Fields.to, \Fields.copies, \Fields.hidden] {
      if Self.readers(now[keyPath: field]) == Self.list(card[keyPath: field]) {
        now[keyPath: field] = card[keyPath: field]
      }
    }
    submitted = Submission(
      rev: rev, to: now.to, copies: now.copies, hidden: now.hidden, xText: isX ? now.text : nil,
      previousRefusal: refusal)
  }

  /// The outbox keeps refusals. A retry can have exactly the same revision and words.
  /// A refusal of a retry says nothing about the first save, even for errors other than conflict.
  func afterRefusal(_ status: CardStatus) -> Self {
    guard let sent = submitted, let text = sent.xText, sent.retried != true,
      status.outbox == .refused, let item = status.refusedEdit, item.id != sent.previousRefusal,
      item.lastError != .conflict, case .object(let fields)? = item.mutation.body["answer"],
      fields["rev"] == .integer(Int64(sent.rev)), case .string(let words)? = fields["text"],
      words.utf8.elementsEqual(text.utf8)
    else { return self }
    var next = self
    next.submitted = nil
    return next
  }

  static var behind: LocalizedStringKey {
    "This draft has changed while you were typing. Your words are kept, and saving puts them in place of the new ones."
  }

  // The owner can type and undo before the read finishes. Remember the last input even if a new
  // card arrives first. Following that card in meet is not input from the text field.
  private var typedXText: String?
  private var beganTypingOn: Int?

  // Only the first newer card can be the pending save. Until the read identifies it,
  // keep its words only while the warning still depends on that comparison.
  private enum RestoreConflict: Equatable {
    case waiting
    case unlessSaved(String)
    case clear, behind
    // Once the words match, follow the card until the owner types again.
    case following
  }
  private var restoreConflict = RestoreConflict.waiting

  private var current: Fields
  var now: Fields {
    get { current }
    set {
      if isX, !sameText(current.text, newValue.text) {
        if typedXText == nil { beganTypingOn = revision }
        if restoreConflict == .following { restoreConflict = .clear }
        typedXText = newValue.text
      }
      current = newValue
    }
  }
  /// What is on the card.
  private(set) var card: Fields
  private(set) var files: [SignedAttachment]
  /// The card has got other words in a field since the owner changed it. Saving puts theirs in its place.
  private(set) var isBehind = false

  init(_ draft: DraftCard) {
    revision = draft.rev
    if case .x = draft.target { isX = true } else { isX = false }
    current = Fields(draft)
    card = current
    files = Addressed(draft.target).attachments
  }

  /// The files that still go. Two of them can be the same in all: then one of them is taken out and not both.
  var filesLeft: [SignedAttachment] {
    var out = now.without
    return files.filter { file in
      guard let at = out.firstIndex(of: file) else { return true }
      out.remove(at: at)
      return false
    }
  }

  mutating func takeOut(_ file: SignedAttachment) {
    if filesLeft.contains(file) { now.without.append(file) }
  }
  mutating func putBack(_ file: SignedAttachment) {
    if let at = now.without.firstIndex(of: file) { now.without.remove(at: at) }
  }

  /// Where the draft goes once these changes are saved. A message to a room or a chat keeps its people.
  func target(of draft: DraftCard) -> SendTarget {
    switch draft.target {
    case .mail(var mail):
      mail.to = Self.list(now.to)
      mail.cc = Self.list(now.copies)
      mail.bcc = Self.list(now.hidden)
      if mail.replyTo == nil { mail.subject = now.subject }
      mail.attachments = filesLeft
      return .mail(mail)
    case .slack(var slack):
      slack.attachments = filesLeft
      return .slack(slack)
    case .x(var post):
      post.attachments = filesLeft
      return .x(post)
    case .text(var text):
      text.attachments = filesLeft
      return .text(text)
    }
  }

  func isChanged(_ draft: DraftCard) -> Bool {
    !sameText(now.text, draft.text) || target(of: draft) != draft.target
  }

  /// The length, links and charge on an X card are for the saved words and attachments.
  func needsXReview(_ draft: DraftCard) -> Bool {
    guard case .x = draft.target else { return false }
    return submitted?.xText != nil || isChanged(draft) || now.withSignature != draft.withSignature
  }

  /// Only prepare takes edits in the same request. X, Messages and Copy need the saved revision.
  @MainActor
  func actions(_ card: CardRecord, _ status: CardStatus, catalog: Catalog) -> [CardAction] {
    guard case .draft(var draft) = card.body, revision == draft.rev,
      now.withSignature == draft.withSignature, !afterRefusal(status).needsXReview(draft)
    else { return [] }
    draft.text = now.text
    draft.target = target(of: draft)
    var edited = card
    edited.body = .draft(draft)
    return catalog.actions(edited, status).filter {
      guard $0.usesDraftWords else { return false }
      if case .sign(.draft) = $0.effect { return true }
      return now == self.card
    }
  }

  private static func list(_ text: String) -> [String] {
    text.split(whereSeparator: { ",;\n".contains($0) }).map {
      $0.trimmingCharacters(in: .whitespaces)
    }
    .filter { !$0.isEmpty }
  }

  // Swift considers composed and decomposed accents equal. X saves the exact bytes.
  private func sameText(_ a: String, _ b: String) -> Bool {
    isX ? a.utf8.elementsEqual(b.utf8) : a == b
  }

  private func sameFields(_ a: Fields, _ b: Fields) -> Bool {
    a == b && sameText(a.text, b.text)
  }

  /// What this device keeps of it: the owner's words, and those of the card that they were written over. Nil while the
  /// two are the same. The switch is no part of it, for it is sent at once.
  var kept: JSONObject? {
    var before = card
    before.withSignature = now.withSignature
    guard !sameFields(now, before) || submitted?.xText != nil,
      let data = try? JSONEncoder().encode(
        Kept(submitted: submitted, now: now, card: before, files: files))
    else { return nil }
    return try? JSONDecoder().decode(JSONObject.self, from: data)
  }

  /// Goes on from what was kept. Whatever the card has got since is met like any other change of it. Words that are
  /// typed already stay.
  mutating func goOn(from kept: JSONObject) {
    guard submitted?.xText == nil, let data = try? JSONEncoder().encode(kept),
      let then = try? JSONDecoder().decode(Kept.self, from: data)
    else { return }
    // Once a card matched the input, meet has already followed any later revisions.
    // The input still rules out restoring the older draft below.
    if let typedXText, restoreConflict != .following { current.text = typedXText }
    guard typedXText == nil, sameFields(now, card) else {
      defer {
        beganTypingOn = nil
        restoreConflict = .waiting
      }
      // New typing wins the read, but the previous save may still change this revision.
      guard isX, let sent = then.submitted, let pending = sent.xText else { return }
      if sent.rev == revision {
        submitted = sent
      } else if sent.rev == beganTypingOn, revision > sent.rev {
        switch restoreConflict {
        case .unlessSaved(let words): isBehind = !sameText(words, pending)
        case .behind: isBehind = true
        case .clear, .following: isBehind = false
        case .waiting: break
        }
      }
      return
    }
    let (next, there) = (card, files)
    (current, card, files) = (then.now, then.card, then.files)
    now.withSignature = next.withSignature
    card.withSignature = next.withSignature
    submitted = then.submitted
    meet(there)
    meet(next)
  }

  mutating func meet(_ draft: DraftCard) {
    revision = draft.rev
    if let beganTypingOn, revision > beganTypingOn, let typedXText {
      meetDuringRestore(draft.text, typed: typedXText)
    }
    meet(Addressed(draft.target).attachments)
    meet(Fields(draft))
  }

  private mutating func meetDuringRestore(_ next: String, typed: String) {
    // Use the input at the time of this revision. A later keystroke cannot change its verdict.
    if restoreConflict == .following { return }
    if sameText(next, typed) {
      restoreConflict = .following
    } else if restoreConflict == .waiting {
      restoreConflict = sameText(next, card.text) ? .clear : .unlessSaved(next)
    } else if sameText(card.text, typed) {
      restoreConflict = .following
    } else if !sameText(next, card.text) {
      restoreConflict = .behind
    }
  }

  /// A file that the draft has no more needs no taking out, and one that comes back later is a new one. Of two that are the
  /// same one can be gone and the other one still there: then one of them is taken out no more.
  private mutating func meet(_ next: [SignedAttachment]) {
    var gone = files
    for file in next {
      if let at = gone.firstIndex(of: file) { gone.remove(at: at) }
    }
    files = next
    var there = next
    now.without = now.without.filter { file in
      if let at = gone.firstIndex(of: file) {
        gone.remove(at: at)
        return false
      }
      guard let at = there.firstIndex(of: file) else { return false }
      there.remove(at: at)
      return true
    }
  }

  /// Prepare may have folded an address or removed a repeat, but it cannot move anyone between lists.
  static func sameReaders(_ target: SendTarget, as frozen: JSONObject) -> Bool {
    guard case .mail(let mail) = target else { return false }
    return [("to", mail.to), ("cc", mail.cc), ("bcc", mail.bcc)].allSatisfy { key, addresses in
      let expected = readers(addresses.joined(separator: ", "))
      return frozen[key] == .array(expected.map(JSONValue.string))
    }
  }

  /// The daemon folds case, writes international domains in ASCII and keeps each reader once.
  private static func readers(_ text: String) -> [String] {
    var seen = Set<String>()
    return list(text).map { raw in
      let parts = raw.split(separator: "@", omittingEmptySubsequences: false)
      guard parts.count == 2,
        String(parts[1]).rangeOfCharacter(from: CharacterSet(charactersIn: "/?#%:\\")) == nil,
        let host = URLComponents(string: "https://\(parts[1])")?.encodedHost
      else { return raw }
      return "\(parts[0])@\(host)".lowercased()
    }.filter { seen.insert($0).inserted }
  }

  private func conflictsWithSave(_ pending: String, from old: String, to next: String) -> Bool {
    !sameText(next, pending) && !sameText(next, old) && !sameText(next, now.text)
  }

  private mutating func meet(_ next: Fields) {
    let pending = submitted?.xText
    if let sent = submitted, revision > sent.rev {
      submitted = nil
      // Reopening can skip revisions. Only follow recipients that still match the submitted list.
      for (field, typed) in [
        (\Fields.to, sent.to), (\Fields.copies, sent.copies), (\Fields.hidden, sent.hidden),
      ] {
        guard typed != card[keyPath: field],
          Self.readers(typed) == Self.list(next[keyPath: field])
        else { continue }
        if now[keyPath: field] == typed { now[keyPath: field] = next[keyPath: field] }
        card[keyPath: field] = next[keyPath: field]
      }
    }

    var isLost = false
    func follow<Value>(
      _ field: WritableKeyPath<Fields, Value>, equal: (Value, Value) -> Bool
    ) {
      if equal(current[keyPath: field], card[keyPath: field]) {
        current[keyPath: field] = next[keyPath: field]
      } else if !equal(next[keyPath: field], card[keyPath: field]),
        !equal(next[keyPath: field], current[keyPath: field])
      {
        isLost = true
      }
    }
    // While a save is in flight, typing the previous card's exact words is also an edit.
    if let pending {
      isLost = conflictsWithSave(pending, from: card.text, to: next.text)
    } else {
      follow(\.text, equal: sameText)
    }
    follow(\.subject, equal: ==)
    follow(\.to, equal: ==)
    follow(\.copies, equal: ==)
    follow(\.hidden, equal: ==)
    follow(\.withSignature, equal: ==)
    card = next
    var words = now
    words.without = []
    isBehind = !sameFields(words, next) && (isBehind || isLost)
  }
}

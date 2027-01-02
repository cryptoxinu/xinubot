import Foundation
import Observation
import XinuCards
import XinuProtocol
import XinuStore
import XinuSync

/// One field of one row.
struct TrackerSpot: Hashable, Sendable {
  let record: RecordId
  let field: String
}

/// Somebody else was faster: both values of the field, side by side, until the owner says which one holds.
struct TrackerConflict: Equatable, Sendable, Identifiable {
  struct Also: Equatable, Sendable, Identifiable {
    let field: TrackerField
    let was: JSONValue?
    let now: JSONValue?
    var id: String { field.name }
  }

  /// The row as it was shown with the question. An answer counts for this revision and no newer one.
  fileprivate(set) var row: TrackerRow
  let field: TrackerField
  let yours: JSONValue
  /// Nil: the field is empty by now.
  let now: JSONValue?
  /// What else is another one than the owner saw when they began.
  let also: [Also]

  var id: TrackerSpot { TrackerSpot(record: row.id, field: field.name) }
}

/// One tracker. It lives as long as the app is open with this Mac. Its rows are kept on this device under a seal, so they
/// are there without a connection too.
@MainActor @Observable
final class TrackerModel {
  enum Saved: Equatable { case saved, conflict, failed }
  typealias Draws = @Sendable (TrackerShown.Ask) async -> TrackerShown

  let space: Slug
  let slug: Slug
  private(set) var isReading = false
  private(set) var isSaving = false
  private(set) var isDeciding = false
  /// Why the last answer to a proposed change did not get through.
  private(set) var waitingProblem: String?
  /// Why the last reading did not work.
  private(set) var problem: String?
  /// The Mac has no such tracker any more.
  private(set) var isGone = false
  @ObservationIgnored let host: any TrackerHost
  @ObservationIgnored private let clock: () -> Date
  @ObservationIgnored private let draws: Draws
  @ObservationIgnored private var request = 0
  /// The changes that the last reading knows of.
  @ObservationIgnored private var known = 0
  @ObservationIgnored private var drawing = 0
  @ObservationIgnored private var drawer: Task<Void, Never>?
  /// So many readings are being written down on this device.
  @ObservationIgnored private var writing = 0
  @ObservationIgnored private var waiters: [CheckedContinuation<Void, Never>] = []
  @ObservationIgnored private var step: Step?

  // Each of these says at which count of removals it was asked for. After the next one it may repeat what is gone for good.
  private var held: Held?
  private var drawn: Drawn?
  private var met: [Met] = []
  private var chosen = Chosen()
  private var waiting: Waiting?
  /// Why the last change of a field was not made.
  private var refusals: [TrackerSpot: String] = [:]

  private struct Held {
    var copy: TrackerCopy
    let purges: Int
  }
  private struct Drawn {
    let shown: TrackerShown
    let purges: Int
  }
  private struct Met {
    var conflict: TrackerConflict
    let purges: Int
  }
  private struct Chosen {
    var choice = TrackerChoice()
    var most = TrackerKit.step
    var purges = 0
  }
  private struct Waiting {
    let proposals: [ProposalRecord]
    let purges: Int
  }
  /// The last change that the owner made here: the row right before it and right after.
  private struct Step {
    let record: RecordId
    let from: Int
    let row: TrackerRow
    let purges: Int
  }

  /// More pages than these are not read for one table. The page says how many rows are left.
  static let mostPages = 50

  init(
    space: Slug, slug: Slug, host: any TrackerHost, clock: @escaping () -> Date = { Date() },
    draws: @escaping Draws = TrackerShown.of
  ) {
    (self.space, self.slug, self.host) = (space, slug, host)
    (self.clock, self.draws) = (clock, draws)
  }

  /// The one of this tracker, or nil for a name that is none and before a Mac is paired.
  static func on(_ stage: Stage, space: Slug, slug: Slug) -> TrackerModel? {
    guard let host = stage.host as? any TrackerHost, isSlug(space), isSlug(slug) else { return nil }
    return stage.lasting("tracker.\(space)/\(slug)") {
      TrackerModel(space: space, slug: slug, host: host)
    }
  }

  nonisolated static func isSlug(_ text: String) -> Bool {
    text.wholeMatch(of: /[a-z0-9][a-z0-9-]{0,63}/) != nil
  }
  nonisolated static func isRecord(_ text: String) -> Bool {
    text.wholeMatch(of: /rec_[0-9A-HJKMNP-TV-Z]{26}/) != nil
  }

  /// The name under which this device keeps it.
  private var listName: String { "tracker/\(space)/\(slug)" }

  /// What was read before something was deleted for good is not shown again: it may hold just that.
  var copy: TrackerCopy? {
    guard let held, host.isClean(held.purges) else { return nil }
    return held.copy
  }

  /// The rows as they are chosen, sorted and put into words. For a moment it is that of the choice before.
  var shown: TrackerShown? {
    guard let drawn, copy != nil, host.isClean(drawn.purges) else { return nil }
    return drawn.shown
  }

  /// What the owner chose to see. The words that they look for go with what was deleted for good: they may repeat it.
  var choice: TrackerChoice {
    get { chosen.purges == host.purges ? chosen.choice : chosen.choice.withoutTexts }
    set {
      guard newValue != choice else { return }
      chosen = Chosen(choice: newValue, purges: host.purges)
      draw()
    }
  }

  func showMore() {
    chosen = Chosen(choice: choice, most: chosen.most + TrackerKit.step, purges: host.purges)
    draw()
  }

  /// The open questions about this row, the oldest first.
  func conflicts(of record: RecordId) -> [TrackerConflict] {
    met.filter { host.isClean($0.purges) && $0.conflict.row.id == record }.map(\.conflict)
  }

  /// The row as the owner's own last change left it, if it was this one before. A question that is open about another
  /// field goes on from there: the owner knows of what they changed themselves.
  func afterOwnChange(_ row: TrackerRow) -> TrackerRow {
    guard let step, host.isClean(step.purges), step.record == row.id, step.from == row.rev else {
      return row
    }
    return step.row
  }

  func refusal(_ spot: TrackerSpot) -> String? { refusals[spot] }
  func refusal(of record: RecordId) -> String? {
    refusals.filter { $0.key.record == record }.min { $0.key.field < $1.key.field }?.value
  }

  /// The figures of the company are decided on their own card, and an approved one is never changed in place.
  var isFigures: Bool { slug == "company-metrics" }

  /// Goes up when somebody changed a row of this tracker, here or elsewhere, and when changes went by without a word.
  var news: Int { (host.trackerNews["\(space)/\(slug)"] ?? 0) + host.jumps }

  /// Why this value cannot be changed now. Nil: it can.
  func whyNot(_ field: TrackerField) -> String? {
    if !host.link.isLive { return TrackerWords.offline }
    switch field.type {
    case .unknown: return String(localized: "Update the app to change this.")
    case .person where copy?.people.isEmpty != false:
      return String(localized: "Your Mac did not say who can be chosen here.")
    default: return nil
    }
  }

  // MARK: Drawing

  /// Filtering, sorting and putting into words takes a while with thousands of rows, so it is done beside the main actor. A
  /// newer choice does not wait for an older one, and an older one that ends later is dropped.
  private func draw() {
    guard let held, host.purges == held.purges else { return }
    drawing += 1
    let (own, purges) = (drawing, held.purges)
    let ask = TrackerShown.Ask(
      copy: held.copy, choice: choice, most: chosen.most, now: clock())
    drawer = Task { [draws] in
      let shown = await draws(ask)
      guard own == drawing, purges == host.purges else { return }
      drawn = Drawn(shown: shown, purges: purges)
    }
  }

  /// Comes back when what is drawn answers to the last choice.
  func settled() async {
    var last = 0
    while last != drawing {
      last = drawing
      await drawer?.value
    }
  }

  // MARK: Reading

  /// Something was changed. A reading that is on its way sees to it at its end, so a bot that writes many rows does not
  /// make it begin anew with each of them, and a change of the owner reads again by itself.
  func follow() async {
    guard news != known, !isReading else { return }
    await load()
  }

  func load() async {
    forget()
    if held == nil { await recall() }
    guard host.link.isLive, !isSaving else { return await settled() }
    request += 1
    let own = request
    isReading = true
    defer { if own == request { isReading = false } }
    repeat {
      known = news
      await read(as: own)
    } while own == request && known != news && problem == nil && host.link.isLive
      && !Task.isCancelled
    // What is told from here on is for the next reading, also while the rows are put into words.
    if own == request { isReading = false }
    await settled()
  }

  /// Not even in the memory of the app does anything stay that was read before something was deleted for good.
  private func forget() {
    let purges = host.purges
    if held?.purges != purges { (held, drawn) = (nil, nil) }
    if waiting?.purges != purges { waiting = nil }
    if step?.purges != purges { step = nil }
    met.removeAll { $0.purges != purges }
    if chosen.purges != purges { chosen = Chosen(choice: choice, purges: purges) }
  }

  /// The rows as this device kept them, until the Mac has answered.
  private func recall() async {
    let purges = host.purges
    guard let stored = await host.storedList(listName), host.isClean(purges),
      let copy = await TrackerCopy.opened(stored), host.isClean(purges), held == nil,
      copy.head.space == space, copy.head.slug == slug
    else { return }
    take(copy, purges)
  }

  private func take(_ copy: TrackerCopy, _ purges: Int) {
    held = Held(copy: copy, purges: purges)
    if let view = choice.view, copy.views[view] == nil { choice.view = nil }
    draw()
  }

  private func read(as own: Int) async {
    var isWriting = false
    func written() {
      guard isWriting else { return }
      isWriting = false
      writing -= 1
      guard writing == 0 else { return }
      for waiter in waiters { waiter.resume() }
      waiters = []
    }
    defer { written() }
    do {
      let at = clock()
      let read = try await host.readList(listName, at: Millis(at.timeIntervalSince1970 * 1000)) {
        // After a removal it is asked for once more.
        written()
        let kept = try await fresh()
        // A change of the owner or a newer reading came in between: this one knows nothing of it, and is not kept.
        guard own == request else { throw CancellationError() }
        isWriting = true
        writing += 1
        return kept
      }
      written()
      guard own == request, read.purges == host.purges, !Task.isCancelled else { return }
      let before = held?.purges == read.purges ? held?.copy : nil
      let copy = await TrackerCopy.made(read.list, readAt: at, after: before)
      guard own == request, read.purges == host.purges, !Task.isCancelled else { return }
      (problem, isGone) = (nil, copy == nil)
      if let copy { take(copy, read.purges) } else { (held, drawn) = (nil, nil) }
    } catch is CancellationError {} catch {
      guard own == request, !Task.isCancelled else { return }
      problem = Words.problem(error)
    }
  }

  private func fresh() async throws -> TrackerKept {
    var all: TrackerPage
    do { all = try await pages(view: nil) } catch DaemonError.refused(let body)
      where body.code == .notFound
    {
      // The tracker is gone, and what this device kept of it goes too.
      return TrackerKept()
    }
    var views: [String: TrackerCopy.Seen] = [:]
    var known = Set(all.rows.map(\.id))
    // Read now, as nobody can be asked for them later without a connection.
    for view in all.views where view.wholeMatch(of: /[a-z][a-z0-9_]{0,39}/) != nil {
      let page = try await pages(view: view)
      views[view] = TrackerCopy.Seen(columns: page.columns, ids: page.rows.map(\.id))
      // Of a very long tracker only the first rows are read. A view finds the others too.
      for row in page.rows where known.insert(row.id).inserted { all.rows.append(row) }
    }
    let hasPeople = all.fields.contains { $0.type == .person }
    return TrackerKept(page: all, views: views, people: hasPeople ? await people() : [:])
  }

  /// The rows moved between two pages, so what was put together is not one state of the tracker.
  private struct Moved: Error {}

  private func pages(view: String?) async throws -> TrackerPage {
    do { return try await onePass(view) } catch is Moved {
      do { return try await onePass(view) } catch is Moved { throw DaemonError.unreadable }
    }
  }

  private func onePass(_ view: String?) async throws -> TrackerPage {
    var whole: TrackerPage?
    var seen: Set<RecordId> = []
    var after: String?
    for _ in 0..<Self.mostPages {
      try Task.checkCancellation()
      let asked = [view.map { "view=\($0)" }, after.map { "after=\($0)" }].compactMap(\.self)
      let path =
        "/trackers/\(space)/\(slug)" + (asked.isEmpty ? "" : "?" + asked.joined(separator: "&"))
      let page: TrackerPage
      do {
        page = try JSONDecoder().decode(TrackerPage.self, from: await host.read(path))
      } catch DaemonError.refused(let body) where body.code == .invalidArgument && after != nil {
        // The last row of the page before is not in this list any more.
        throw Moved()
      }
      guard page.space == space, page.slug == slug else { throw DaemonError.unreadable }
      for row in page.rows {
        guard Self.isRecord(row.id), row.rev > 0 else { throw DaemonError.unreadable }
        guard seen.insert(row.id).inserted else { throw Moved() }
      }
      if whole == nil { whole = page } else { whole?.rows += page.rows }
      after = page.next
      guard let after else { break }
      guard after == page.rows.last?.id else { throw DaemonError.unreadable }
    }
    guard let whole else { throw DaemonError.unreadable }
    return whole
  }

  private struct People: Decodable {
    struct Person: Decodable {
      let entityId: String
      let name: String
    }
    let people: [Person]
  }

  /// Names for the people of the rows. A table without them is still the table, so a failure costs only the names.
  private func people() async -> [String: String] {
    guard let data = try? await host.read("/entities?space=\(space)"),
      let answer = try? JSONDecoder().decode(People.self, from: data)
    else { return [:] }
    return Dictionary(answer.people.map { ($0.entityId, $0.name) }) { first, _ in first }
  }

  // MARK: Changing

  /// `row` is the row as the owner saw it when they began: its revision goes along, so that a change by somebody else in
  /// the meantime is not written over.
  @discardableResult
  func save(_ value: JSONValue, in field: TrackerField, of row: TrackerRow) async -> Saved {
    // The answer belongs to the removals that this device knew of when it asked, whatever it hears until then.
    let purges = host.purges
    guard !isSaving, !isFigures, host.isClean(purges), whyNot(field) == nil else { return .failed }
    let spot = TrackerSpot(record: row.id, field: field.name)
    isSaving = true
    // A reading that is on its way does not know of this change.
    request += 1
    isReading = false
    refusals[spot] = nil
    let result = await send(value, field, row, purges)
    if result == .saved { met.removeAll { $0.conflict.id == spot } }
    isSaving = false
    // Also after a refusal and a lost answer: only the Mac knows how the row is now.
    await load()
    return result
  }

  /// `tries`: so often it is sent, if others write the very same value again and again.
  private func send(
    _ value: JSONValue, _ field: TrackerField, _ row: TrackerRow, _ purges: Int, tries: Int = 3
  ) async -> Saved {
    let spot = TrackerSpot(record: row.id, field: field.name)
    let op: JSONObject = [
      "type": .string("upsert"), "recordId": .string(row.id), "rev": .integer(Int64(row.rev)),
      "values": .object([field.name: value]),
    ]
    let mutation = Mutation(
      kind: .other, route: "POST /trackers/\(space)/\(slug)/records", body: ["op": .object(op)])
    do {
      let written = try await host.now(mutation).read(RecordWritten.self)
      guard written.id == row.id, written.rev >= row.rev else { throw DaemonError.unreadable }
      guard purges == host.purges else { return .saved }
      var data = row.data
      data[field.name] = value == .null ? nil : value
      var newer = row
      (newer.data, newer.rev, newer.shown) = (data, written.rev, [:])
      step = Step(record: row.id, from: row.rev, row: newer, purges: purges)
      await put(newer, purges)
      // The owner knows of their own change, so it raises no question about the other fields that they are asked about.
      if written.rev == row.rev + 1 {
        for place in met.indices
        where met[place].conflict.row.id == row.id && met[place].conflict.row.rev == row.rev {
          met[place].conflict.row.data = data
          met[place].conflict.row.rev = written.rev
        }
      }
      return .saved
    } catch DaemonError.refused(let body) where body.code == .conflict {
      guard purges == host.purges else {
        refusals[spot] = TrackerWords.overtaken
        return .failed
      }
      return await meet(body.details ?? [:], value, field, row, purges, tries: tries)
    } catch {
      refusals[spot] = Words.problem(error)
      return .failed
    }
  }

  private func put(_ row: TrackerRow, _ purges: Int) async {
    if held?.purges == purges {
      held?.copy.put(row)
      draw()
    }
    await correct(.put(row), purges)
  }

  /// What this device keeps for the next start goes along with every row that is known to be another one by now. Without
  /// this, an old value would stand there again after a start without a connection.
  private func correct(_ change: TrackerKept.Change, _ purges: Int) async {
    if writing > 0 { await withCheckedContinuation { waiters.append($0) } }
    guard purges == host.purges, let keep = await host.listKeeper(listName), purges == host.purges,
      let stored = await host.storedList(listName),
      let newer = await TrackerKept.corrected(stored, change), purges == host.purges
    else { return }
    _ = await keep(newer)
  }

  private func meet(
    _ details: JSONObject, _ value: JSONValue, _ field: TrackerField, _ row: TrackerRow,
    _ purges: Int, tries: Int
  ) async -> Saved {
    let spot = TrackerSpot(record: row.id, field: field.name)
    let reason = details["reason"]
    if reason == .string("removed") || details["removed"] == .bool(true) {
      if held?.purges == purges {
        held?.copy.remove(row.id)
        draw()
      }
      met.removeAll { $0.conflict.row.id == row.id }
      refusals[spot] = TrackerWords.gone
      await correct(.remove(row.id), purges)
      return .failed
    }
    if reason == .string("key_taken") {
      refusals[spot] = TrackerWords.taken
      return .failed
    }
    guard case .object(let data)? = details["data"], case .integer(let newer)? = details["rev"],
      details["id"] == .string(row.id), let rev = Int(exactly: newer), rev > row.rev
    else {
      refusals[spot] = TrackerWords.review
      return .failed
    }
    let origin = Self.origin(details["origin"])
    var newest = row
    (newest.data, newest.rev, newest.origin, newest.shown) = (data, rev, origin, [:])
    await put(newest, purges)
    guard purges == host.purges else {
      refusals[spot] = TrackerWords.overtaken
      return .failed
    }
    func kept(_ name: String, _ data: JSONObject) -> JSONValue? {
      data[name].flatMap { $0 == .null ? nil : $0 }
    }
    let now = kept(field.name, data)
    if now == (value == .null ? nil : value) {
      // Both left it empty, and nothing is there that could be somebody's word.
      guard value != .null else { return .saved }
      // The answer to an earlier try was lost, or somebody else wrote the same. It goes once more, so that it is the word
      // of the owner.
      if tries > 1 { return await send(value, field, newest, purges, tries: tries - 1) }
      refusals[spot] = TrackerWords.review
      return .failed
    }
    let also = (held?.copy.head.fields ?? []).compactMap { other -> TrackerConflict.Also? in
      let (was, now) = (kept(other.name, row.data), kept(other.name, data))
      return other.name == field.name || was == now
        ? nil : TrackerConflict.Also(field: other, was: was, now: now)
    }
    let new = Met(
      conflict: TrackerConflict(row: newest, field: field, yours: value, now: now, also: also),
      purges: purges)
    if let place = met.firstIndex(where: { $0.conflict.id == spot }) {
      met[place] = new
    } else {
      met.append(new)
    }
    return .conflict
  }

  /// Whose word a value is that came with the answer to a change. Where the Mac does not say, it came from outside.
  private static func origin(_ said: JSONValue?) -> Origin {
    guard case .string(let name)? = said else { return .untrusted }
    let origin = Origin(rawValue: name)
    if case .unknown = origin { return .untrusted }
    return origin
  }

  /// The owner has seen both. Theirs is sent once more with the revision that they were shown, so a still newer change
  /// is asked about again. Only for the question that they answer: another one may stand in its place by now.
  func takeMine(_ conflict: TrackerConflict) async -> Saved {
    guard conflicts(of: conflict.row.id).contains(conflict) else { return .failed }
    // It stays until the Mac has taken it, so that the value of the owner is not lost on the way.
    return await save(conflict.yours, in: conflict.field, of: conflict.row)
  }

  func keepTheirs(_ conflict: TrackerConflict) {
    met.removeAll { $0.conflict == conflict }
    refusals[conflict.id] = nil
  }

  func clearRefusals(of record: RecordId) {
    refusals = refusals.filter { $0.key.record != record }
  }

  // MARK: What waits for a yes

  /// The changes of this row that wait for the owner.
  func proposals(for record: RecordId) -> [ProposalRecord] {
    guard let waiting, host.isClean(waiting.purges) else { return [] }
    return waiting.proposals.filter { TrackerProposal.records(of: $0).contains(record) }
  }

  func readProposals() async {
    guard host.link.isLive else { return }
    let purges = host.purges
    // The table is a table without them, so a failure is not said here. They wait in the inbox as well.
    guard let all = try? await host.openProposals(), purges == host.purges else { return }
    let own = "\(space)/\(slug)"
    waiting = Waiting(
      proposals: all.filter { $0.kind == .trackerField && $0.target == own && $0.state == .open },
      purges: purges)
  }

  /// The owner has read what it says of this row, so the answer is for this row and no other one. What it changed is read
  /// again, whatever came of it.
  func decide(_ proposal: ProposalRecord, for record: RecordId, keeps: Bool) async {
    guard host.link.isLive, !isDeciding, !isFigures else { return }
    var answer = ProposalAnswer(keeps: keeps)
    switch TrackerProposal.part(of: proposal, for: record) {
    case .whole: break
    case .row: answer.records = [record]
    case .elsewhere: return
    }
    isDeciding = true
    waitingProblem = nil
    do {
      switch try await host.answer(proposal.id, answer) {
      case .done, .restWaits: break
      case .needsSignature, .contradicts: waitingProblem = TrackerWords.elsewhere
      }
    } catch { waitingProblem = Words.problem(error) }
    isDeciding = false
    await readProposals()
    await load()
  }
}

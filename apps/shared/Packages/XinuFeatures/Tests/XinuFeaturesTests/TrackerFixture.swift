import Foundation
import XinuCards
import XinuCardsTesting
import XinuProtocol
import XinuStore
import XinuSync

@testable import XinuFeatures

/// A Mac with one tracker, which keeps the rule of the daemon for a change: only the revision that it has itself may be
/// written over (`daemon/test/trackers/table-and-trips.test.ts` proves the same answers through the real one).
@MainActor final class TrackerFixture: TrackerHost {
  var link = LinkState.live
  /// The lists of this device, and what it knows of removals.
  let device: HarnessHost
  var purges: Int {
    get { device.purges }
    set { device.purges = newValue }
  }
  var isUnsure: Bool {
    get { device.isUnsure }
    set { device.isUnsure = newValue }
  }
  var jumps: Int {
    get { device.jumps }
    set { device.jumps = newValue }
  }
  var trackerNews: [String: Int] = [:]
  var proposalNews = 0
  var proposals: [ProposalRecord] = []
  private(set) var answers: [(id: ProposalId, keeps: Bool, records: [RecordId])] = []
  var page: TrackerPage
  var views: [String: TrackerCopy.Seen] = [:]
  var people: [String: String] = [:]
  /// Other trackers of the list, by space and slug.
  var others: [(space: Slug, slug: Slug)] = []
  var rowsPerPage = 200
  /// Runs before the next change is looked at: what somebody else does in the meantime.
  var before: (@MainActor () -> Void)?
  /// The next change does not get through.
  var isCutOff = false
  /// Runs when an answer has left the Mac and is not here yet.
  var whenRead: (@MainActor (String) -> Void)?
  var failsToRead = false
  /// Runs when a reading is whole and before this device writes it down.
  var whenWritten: (@MainActor () async -> Void)?
  /// The tracker was removed on the Mac.
  var isGone = false
  /// Who keeps each one, by its name. Nil: the Mac does not say.
  var writers: [Slug: [Slug]]?
  private(set) var asked: [String] = []
  private(set) var sent: [Mutation] = []

  /// `device`: with what it kept from the start before.
  init(_ page: TrackerPage, device: HarnessHost = HarnessHost()) {
    (self.page, self.device) = (page, device)
  }

  func isClean(_ purges: Int) -> Bool { device.isClean(purges) }
  func storedList(_ name: String) async -> ListCopy? { await device.storedList(name) }
  func listKeeper(_ name: String) async -> ListKeeper? { await device.listKeeper(name) }
  func readList<List: Codable & Sendable>(
    _ name: String, at: Millis, _ read: @MainActor () async throws -> List
  ) async throws -> ListRead<List> {
    guard let whenWritten else { return try await device.readList(name, at: at, read) }
    let list = try await read()
    await whenWritten()
    return try await device.readList(name, at: at) { list }
  }

  func openProposals() async throws -> [ProposalRecord] { proposals }
  func answer(_ proposal: ProposalId, _ answer: ProposalAnswer) async throws -> ProposalOutcome {
    answers.append((proposal, answer.keeps, answer.records))
    guard let place = proposals.firstIndex(where: { $0.id == proposal }) else { return .done }
    let old = proposals.remove(at: place)
    let rest = Set(TrackerProposal.records(of: old)).subtracting(answer.records)
    // What nobody has answered yet goes on waiting, as a proposal of its own.
    if !answer.records.isEmpty, !rest.isEmpty {
      var next = old
      next.id = "\(proposal)_rest"
      next.source = .object(["records": .array(rest.sorted().map(JSONValue.string))])
      proposals.append(next)
    }
    return .done
  }

  func read(_ path: String) async throws -> Data {
    asked.append(path)
    if failsToRead { throw DaemonError.down }
    defer { whenRead?(path) }
    guard let parts = URLComponents(string: path) else { throw DaemonError.unreadable }
    let query = Dictionary(
      (parts.queryItems ?? []).map { ($0.name, $0.value ?? "") }
    ) { first, _ in first }
    switch parts.path {
    case "/trackers":
      let all = [(space: page.space, slug: page.slug)] + others
      return try JSONEncoder().encode(
        TrackersAnswer(
          trackers: all.map {
            var listed = TrackerListed(
              space: $0.space, slug: $0.slug, rows: page.rows.count, private: false, updatedAt: 1)
            listed.writers = writers?[$0.slug]
            return listed
          }))
    case "/entities":
      let all = people.sorted { $0.key < $1.key }
        .map { ["entityId": $0.key, "name": $0.value] }
      return try JSONEncoder().encode(["people": all])
    default:
      if isGone {
        throw DaemonError.refused(
          ErrorBody(code: .notFound, message: "no such tracker", retryable: false))
      }
      return try JSONEncoder().encode(try rows(query))
    }
  }

  private func rows(_ query: [String: String]) throws -> TrackerPage {
    var answer = page
    if let view = query["view"].flatMap({ views[$0] }) {
      answer.columns = view.columns
      answer.rows = view.ids.compactMap { id in page.rows.first { $0.id == id } }
      answer.total = answer.rows.count
    }
    if let after = query["after"] {
      guard let place = answer.rows.firstIndex(where: { $0.id == after }) else {
        throw DaemonError.refused(
          ErrorBody(code: .invalidArgument, message: "no such row", retryable: false))
      }
      answer.rows.removeFirst(place + 1)
    }
    if answer.rows.count > rowsPerPage {
      answer.rows = Array(answer.rows.prefix(rowsPerPage))
      answer.next = answer.rows.last?.id
    }
    return answer
  }

  func now(_ mutation: Mutation) async throws -> JSONValue {
    sent.append(mutation)
    if isCutOff { throw DaemonError.down }
    before?()
    before = nil
    guard case .object(let op)? = mutation.body["op"], case .string(let id)? = op["recordId"],
      case .integer(let rev)? = op["rev"], case .object(let values)? = op["values"]
    else { throw DaemonError.unreadable }
    guard let place = page.rows.firstIndex(where: { $0.id == id }) else {
      throw DaemonError.refused(
        ErrorBody(
          code: .conflict, message: "removed", retryable: false,
          details: ["reason": .string("removed")]))
    }
    let row = page.rows[place]
    guard row.rev == Int(rev) else {
      throw DaemonError.refused(
        ErrorBody(
          code: .conflict, message: "changed since", retryable: false,
          details: [
            "reason": .string("changed_since"), "id": .string(id), "rev": .integer(Int64(row.rev)),
            "data": .object(row.data), "origin": .string(row.origin.rawValue),
            "removed": .bool(false),
          ]))
    }
    // The value that stands there already becomes the word of the owner.
    let confirms = values.allSatisfy { row.data[$0.key] == $0.value }
    change(id, values, by: confirms ? .owner : nil)
    return .object([
      "id": .string(id), "rev": .integer(rev + 1), "change": .string("changed"),
    ])
  }

  /// A change that is made on the Mac.
  func change(_ id: RecordId, _ values: JSONObject, by origin: Origin? = nil) {
    guard let place = page.rows.firstIndex(where: { $0.id == id }) else { return }
    for (field, value) in values { page.rows[place].data[field] = value == .null ? nil : value }
    page.rows[place].rev += 1
    if let origin { page.rows[place].origin = origin }
  }

  func history(of record: RecordId, after: Int?) async throws -> RecordHistoryAnswer {
    RecordHistoryAnswer(
      id: record, space: page.space, tracker: page.slug, title: "", rev: 1, removed: false,
      revisions: [])
  }
}

/// Holds up whoever comes by until it is opened.
actor Latch {
  private var waiters: [CheckedContinuation<Void, Never>] = []
  private var isOpen = false
  var isWaiting: Bool { !waiters.isEmpty }
  func pass() async {
    if !isOpen { await withCheckedContinuation { waiters.append($0) } }
  }
  func open() {
    isOpen = true
    for waiter in waiters { waiter.resume() }
    waiters = []
  }
}

/// Invented rows for the tests and the pictures.
enum TrackerRows {
  static func id(_ number: Int) -> RecordId {
    "rec_01JZ" + String(repeating: "0", count: 20) + (number < 10 ? "0" : "") + "\(number)"
  }

  static func row(_ number: Int, _ data: JSONObject, origin: Origin = .owner) -> TrackerRow {
    TrackerRow(id: id(number), rev: 1, data: data, shown: [:], origin: origin, updatedAt: 1)
  }

  static func page(
    _ slug: Slug, _ fields: [TrackerField], key: [String], views: [String] = [],
    _ rows: [TrackerRow]
  ) -> TrackerPage {
    TrackerPage(
      space: "work", slug: slug, fields: fields, key: key, protected: [], ownerOnly: [],
      writers: [], private: false, views: views, columns: fields.map(\.name), rows: rows,
      total: rows.count)
  }

  static func money(_ minor: Int64, _ currency: String) -> JSONValue {
    TrackerMoney(minor: minor, currency: currency).value
  }

  static let dealFields = [
    TrackerField(name: "firm", type: .text),
    TrackerField(
      name: "stage", type: .select, options: ["lead", "contacted", "meeting", "passed"]),
    TrackerField(name: "amount", type: .money),
    TrackerField(name: "next_step_due", type: .date),
    TrackerField(name: "contact", type: .person),
  ]

  static let deals = page(
    "pipeline", dealFields, key: ["firm"], views: ["overdue"],
    [
      row(
        1,
        [
          "firm": .string("Alder Partners"), "stage": .string("meeting"),
          "amount": money(25_000_000, "EUR"), "next_step_due": .string("2027-03-12"),
          "contact": .string("ent_ada"),
        ]),
      row(
        2,
        [
          "firm": .string("Lantern Fund"), "stage": .string("lead"),
          "amount": money(9_600_000, "EUR"),
        ], origin: .untrusted),
      row(
        3,
        [
          "firm": .string("Old Mill"), "stage": .string("contacted"),
          "amount": money(9_500_000, "USD"), "next_step_due": .string("2027-01-08"),
        ], origin: .imported),
      row(4, ["firm": .string("Émile & Co"), "stage": .string("lead")]),
    ])

  @MainActor static func dealsHost() -> TrackerFixture {
    let host = TrackerFixture(deals)
    host.people = ["ent_ada": "Ada Example"]
    host.views = ["overdue": .init(columns: ["firm", "next_step_due"], ids: [id(3), id(1)])]
    return host
  }

  // MARK: Trips

  static func time(_ local: String, _ zone: String) -> JSONValue {
    .object(["local": .string(local), "timeZone": .string(zone)])
  }

  static func part(
    _ number: Int, _ kind: String, _ provider: String, service: String = "",
    _ start: JSONValue?, _ end: JSONValue?, from: String = "", to: String = "",
    status: String = "booked", trip: String = "Two cities", origin: Origin = .agent
  ) -> TrackerRow {
    var data: JSONObject = [
      "trip": .string(trip), "kind": .string(kind), "provider": .string(provider),
      "service": .string(service), "start_place": .string(from), "end_place": .string(to),
      "status": .string(status),
    ]
    data["start"] = start
    data["end"] = end
    return row(number, data, origin: origin)
  }

  static let tripFields =
    ["trip", "kind", "provider", "service", "start_place", "end_place", "status"]
    .map { TrackerField(name: $0, type: .text) }
    + [
      TrackerField(name: "start", type: .datetime), TrackerField(name: "end", type: .datetime),
    ]

  static func trips(_ rows: [TrackerRow]) -> TrackerPage {
    page("trips", tripFields, key: ["trip", "service"], rows)
  }
}

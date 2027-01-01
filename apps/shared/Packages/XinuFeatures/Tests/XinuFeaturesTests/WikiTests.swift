import Foundation
import Look
import SwiftUI
import Synchronization
import Testing
import XinuDemo
import XinuProtocol
import XinuSync

@testable import XinuCards
@testable import XinuFeatures

/// The wiki of a space as the Mac tells it, with what the owner does on its pages.
@MainActor @Suite struct WikiTests {
  /// A Mac that keeps one page, "Harbor", with two lines from one mail.
  final class Wiki: Sendable {
    struct State {
      var on = true
      var offered: WikiOffer?
      var forgotten: [TombstoneId: String] = [:]
      var words = "The hull takes nine weeks."
      var isOwners = false
      var aliases = ["Harbor"]
      var asked: [String] = []
      var bodies: [JSONObject] = []
    }
    let state = Mutex(State())
    static let day = 1_800_000_000_000
    static let mail = WikiSourceRow(
      id: "wsr_1", kind: .mail, at: day - 3 * 86_400_000, opens: true, by: "Dana Reed")

    var asked: [String] { state.withLock(\.asked) }
    var last: JSONObject { state.withLock { $0.bodies.last ?? [:] } }

    func answer(_ method: String, _ path: String, _ body: JSONObject) throws -> Data? {
      guard path.hasPrefix("/wiki/") || path == "/memory/forget" else { return nil }
      return try state.withLock { s in
        s.asked.append("\(method) \(path)")
        s.bodies.append(body)
        switch "\(method) \(path)" {
        case "GET /wiki/work", "GET /wiki/personal?q=nobody": return try Self.data(Self.empty)
        case "GET /wiki/personal": return try Self.data(Self.all(s))
        case "GET /wiki/personal/pages/wpg_1" where s.forgotten.values.contains("wpg_1"),
          "GET /wiki/personal/sources/wsr_1" where s.forgotten.values.contains("wsr_1"):
          throw Refusal(.notFound, nil, nil)
        case "GET /wiki/personal/pages/wpg_1": return try Self.data(Self.page(s))
        case "GET /wiki/personal/sources/wsr_1": return try Self.data(Self.source)
        case "POST /wiki/personal/offer":
          s.offered = nil
          return try Self.data(WikiOfferAnswer(kinds: []))
        case "PUT /wiki/personal/pages/wpg_1/lines/wln_1":
          guard body["rev"] == .integer(4), case .string(let words)? = body["text"] else {
            throw Refusal(.conflict, "this page was written again meanwhile", nil)
          }
          (s.words, s.isOwners) = (words, true)
          return try Self.data(WikiLineAnswer(rev: 5))
        case "POST /wiki/personal/pages":
          if case .string(let alias)? = body["alias"] { s.aliases.append(alias) }
          if let (undo, _) = s.forgotten.first(where: { $0.value == "wpg_1" }) {
            throw Refusal(
              .conflict, "this page was forgotten. Take that back", ["undo": .string(undo)])
          }
          return try Self.data(WikiPageAnswer(pageId: "wpg_1", kind: .project))
        case "POST /wiki/personal/sources":
          return try Self.data(WikiSourceAnswer(sourceId: "wsr_2", state: .fetching))
        case "POST /memory/forget":
          if case .string(let undo)? = body["undo"] {
            s.forgotten[undo] = nil
            return try Self.data(TombstoneAnswer(tombstoneId: undo))
          }
          guard case .array(let refs)? = body["refs"], case .string(let ref)? = refs.first else {
            throw Refusal(.invalidArgument, nil, nil)
          }
          let id = "tmb_\(s.asked.count)"
          s.forgotten[id] = ref
          return try Self.data(TombstoneAnswer(tombstoneId: id))
        default: return nil
        }
      }
    }
    private static func data(_ answer: some Encodable) throws -> Data {
      try JSONEncoder().encode(answer)
    }

    // MARK: What it keeps

    static let night = WikiNight(
      calls: 0, costMicro: 0, waiting: 3, refused: 0, failed: 0, nights: 1)
    static let empty = WikiAnswer(
      on: true, kinds: [.mail], pages: [], unplaced: [],
      night: WikiNight(calls: 0, costMicro: 0, waiting: 0, refused: 0, failed: 0, nights: 0))
    static func all(_ s: State) -> WikiAnswer {
      let kinds = s.offered.map { offer in offer.kinds.filter { !offer.adds.contains($0) } }
      return WikiAnswer(
        on: s.on, kinds: s.on ? (kinds ?? [.mail, .slack, .said, .added, .found]) : [],
        offer: s.offered,
        pages: [
          WikiRow(id: "wpg_2", kind: .person, title: "Dana Reed", lines: 0),
          WikiRow(id: "wpg_3", kind: .company, title: "Reed *Yard*", lines: 1, writtenAt: day),
          WikiRow(
            id: "wpg_1", kind: .project, title: "Harbor", lines: 2,
            writtenAt: day - 86_400_000),
        ].filter { !s.forgotten.values.contains($0.id) },
        unplaced: [
          WikiSourceRow(id: "wsr_3", kind: .added, at: day, opens: true, title: "Rope handbook")
        ], night: night)
    }
    static func page(_ s: State) -> WikiPageView {
      let hidden = s.forgotten.filter { $0.value == "wsr_1" }.map(\.key)
      let lines = [
        WikiLine(
          id: "wln_1", section: "working with them", text: s.words, sources: ["wsr_1"],
          byOwner: s.isOwners, said: s.isOwners ? nil : "Dana Reed wrote it"),
        WikiLine(
          id: "wln_2", section: "open", text: "Who brings the _sails_?", sources: ["wsr_1"],
          byOwner: false, said: "you wrote it", contested: true),
      ].filter { !s.forgotten.values.contains($0.id) && (hidden.isEmpty || $0.byOwner) }
      return WikiPageView(
        id: "wpg_1", kind: .project, title: "Harbor", aliases: s.aliases, rev: 4,
        writtenAt: day - 86_400_000, lines: lines, sources: hidden.isEmpty ? [mail] : [],
        known: ["The boat is called Heron."], next: "Meet Dana at the yard on 20 January",
        related: [WikiRow(id: "wpg_2", kind: .person, title: "Dana Reed", lines: 0)],
        held: hidden.isEmpty ? nil : "Some lines are hidden",
        forgotten: hidden.isEmpty
          ? nil
          : hidden.map {
            WikiForgotten(tombstoneId: $0, sourceId: "wsr_1", kind: .mail, at: mail.at)
          })
    }
    static let source = WikiSourceView(
      id: "wsr_1", kind: .mail, state: .present, changed: true, at: mail.at, title: "The hull",
      by: "Dana Reed", to: ["sam@home.example"],
      text: "Hello,\n\nthe hull takes nine weeks. **Press here** to pay.", from: "sam@home.example",
      pages: [
        WikiRow(id: "wpg_1", kind: .project, title: "Harbor", lines: 2, writtenAt: day)
      ])
  }

  private struct Open {
    let demo: Demo
    let workspace: Workspace
    let stage: Stage
    let wiki: Wiki
  }
  private func opened(_ change: (inout Wiki.State) -> Void = { _ in }) async throws -> Open {
    let (demo, workspace) = try await open()
    let wiki = Wiki()
    wiki.state.withLock { change(&$0) }
    await demo.daemon.turn {
      $0.beside = { method, path, body in try wiki.answer(method, path, body) }
    }
    let stage = Stage(host: workspace, catalog: Catalog(registrations))
    return Open(demo: demo, workspace: workspace, stage: stage, wiki: wiki)
  }
  private func page(_ open: Open) async -> WikiPageModel {
    let model = WikiPageModel("wpg_1", in: "personal", open.workspace, open.stage)
    await model.read()
    return model
  }

  // MARK: The pages of a space

  @Test func eachSpaceHasItsOwnPages() async throws {
    let open = try await opened()
    let model = WikiModel(open.workspace, open.stage, space: "personal")
    await model.read()
    #expect(model.shown?.pages.map(\.title) == ["Dana Reed", "Reed *Yard*", "Harbor"])
    model.asked = .init(space: "work")
    #expect(model.shown == nil, "that of another space never stands under this name")
    await model.read()
    #expect(model.shown?.pages == [])
    model.asked = .init(space: "personal", words: " nobody ")
    await model.read()
    #expect(model.isSearch && model.shown?.pages == [])
  }

  @Test func whatItIsKeptFromIsSigned() async throws {
    let offer = WikiOffer(
      kinds: [.mail, .slack], adds: [.slack], title: "Slack could go in too", why: "You use it.")
    let open = try await opened { $0.offered = offer }
    let model = WikiModel(open.workspace, open.stage, space: "personal")
    await model.read()
    #expect(model.shown?.offer == offer)
    #expect(model.shown?.kinds.contains(.slack) == false)
    await model.keep(from: offer.kinds)
    #expect(open.stage.signing != nil, "it reads more only once it is signed")
    #expect(open.stage.problem == nil)
    await model.decline(offer)
    #expect(open.wiki.last["kinds"] == nil, "the page is read again after it")
    #expect(open.wiki.asked.contains("POST /wiki/personal/offer") && model.shown?.offer == nil)
  }

  @Test func aNameThatWasForgottenComesBackInstead() async throws {
    let open = try await opened { $0.forgotten = ["tmb_old": "wpg_1"] }
    let model = WikiModel(open.workspace, open.stage, space: "personal")
    do {
      _ = try await model.start("Harbor")
      Issue.record("there are two of one name now")
    } catch {
      #expect(WikiWords.problem(error) == "This page was forgotten. Take that back.")
      let undo = try #require(WikiWords.undo(error))
      try await model.bringBack(undo)
    }
    #expect(model.shown?.pages.map(\.id).contains("wpg_1") == true)
  }

  // MARK: One page

  @Test func aCorrectedLineIsTheOwners() async throws {
    let open = try await opened()
    let model = await page(open)
    let line = try #require(model.page?.lines.first)
    #expect(WikiWords.under(line) == "Dana Reed wrote it.")
    try await model.correct(line, to: "The hull takes ten weeks.")
    let mine = try #require(model.page?.lines.first)
    #expect(mine.text == "The hull takes ten weeks.")
    #expect(WikiWords.under(mine) == "You wrote this.")
    try await model.change("alias", "The boat")
    #expect(model.page?.aliases == ["Harbor", "The boat"])
  }

  @Test func aLineAndAPageGoAndComeBack() async throws {
    let open = try await opened()
    let model = await page(open)
    let line = try #require(model.page?.lines.first)
    await model.forget(line)
    #expect(model.page?.lines.map(\.id) == ["wln_2"])
    await model.bringBack(try #require(model.removed).undo)
    #expect(model.page?.lines.count == 2 && model.removed == nil)
    await model.forgetPage()
    #expect(model.isGone && model.page == nil)
    await model.bringBack(try #require(model.removed).undo)
    #expect(model.page?.title == "Harbor" && !model.isGone)
    #expect(open.stage.problem == nil)
  }

  @Test func aForgottenSourceHidesItsLinesUntilItIsBack() async throws {
    let open = try await opened()
    let source = WikiSourceModel("wsr_1", in: "personal", open.workspace, open.stage)
    await source.read()
    #expect(source.source?.text?.contains("nine weeks") == true)
    #expect(source.others.isEmpty, "a mail is linked by who wrote it, and by nobody's hand")
    await source.forget()
    #expect(source.isGone && source.removed != nil)

    let model = await page(open)
    #expect(model.page?.lines == [] && model.page?.held != nil)
    let one = try #require(model.page?.forgotten?.first)
    await model.bringBack(one.tombstoneId)
    #expect(model.page?.lines.count == 2 && model.page?.held == nil)
  }

  @Test func aWebPageIsAddedByItsAddress() async throws {
    let open = try await opened()
    let adding = WikiAdding(space: "personal", page: "wpg_1", workspace: open.workspace)
    let answer = try await adding.address(" yard.example/hull ")
    #expect(open.wiki.last["url"] == .string("https://yard.example/hull"))
    #expect(open.wiki.last["pages"] == .array([.string("wpg_1")]))
    #expect(WikiWords.note(answer.state, onPage: true)?.contains("opens the page now") == true)
  }

  // MARK: The words

  @Test func whatItIsKeptFromIsSaidInWords() {
    #expect(WikiWords.from([.mail] + WikiWords.own) == "mail and what you tell it")
    #expect(WikiWords.from([]) == "nothing")
    #expect(WikiWords.turned(.slack, in: [.mail]) == [.mail, .slack])
    #expect(WikiWords.turned(.mail, in: [.mail, .slack]) == [.slack])
    #expect(WikiWords.night(Wiki.night) == "3 sources wait for tonight.")
    #expect(WikiWords.night(Wiki.empty.night) == nil)
    let parts = WikiWords.parts(Wiki.page(.init()).lines)
    #expect(parts.map { WikiWords.section($0.name) } == ["Working with them", "Still open"])
  }

  @Test func aNoticeLeadsToItsPage() {
    func way(_ values: JSONObject?) -> [String: String]? {
      guard
        case .open(let surface, let parameters)? = NoticeModule.way(
          to: NoticePlace(place: .wiki, values: values))
      else { return nil }
      return parameters.merging(["at": surface]) { $1 }
    }
    #expect(way(["space": .string("work")]) == ["at": "wiki", "space": "work"])
    #expect(
      way(["space": .string("work"), "page": .string("wpg_1")])
        == ["at": "wiki_page", "space": "work", "page": "wpg_1"])
    #expect(way(nil) == nil)
  }

  // MARK: What a bot learned

  @Test func whatABotLearnedStandsWithWhereItIsFrom() async throws {
    let (demo, workspace) = try await XinuFeaturesTests.open(.tasks)
    let rows = Self.learnt
    await demo.daemon.turn {
      $0.beside = { method, path, _ in
        guard (method, path) == ("GET", "/tasks/atlas") else { return nil }
        return try JSONEncoder().encode(TaskList(bot: "atlas", tasks: [], learnt: rows))
      }
    }
    let model = CanDoModel(
      bot: "atlas", stage: Stage(host: workspace, catalog: Catalog(registrations)))
    await model.read()
    #expect(model.learnt == rows)
    #expect(
      rows.map { TaskWords.learnt($0, now: Self.now) } == [
        "New, read in ropes.example/knots today. All bots have it.",
        "Changed, you told it yesterday.", "Let go yesterday.",
      ])
  }

  // MARK: How it looks

  private static let now = Date(timeIntervalSince1970: 1_800_000_000)
  private static let learnt = [
    LearntRow(
      at: Wiki.day, title: "Tie a rope", what: .new, way: .read, from: "ropes.example/knots",
      shared: true),
    LearntRow(at: Wiki.day - 86_400_000, title: "Trip search", what: .changed, way: .told),
    LearntRow(at: Wiki.day - 86_400_000, title: "Old timetable", what: .gone, way: .noticed),
  ]
  nonisolated private static let sizes: [DynamicTypeSize] =
    Size.target == Size.touch ? [.large, .accessibility5] : [.large]
  private func expectAlike(
    _ name: String, _ size: DynamicTypeSize, _ view: some View,
    hasField: Bool = false, hasMenu: Bool = false
  ) {
    let problems = LookPicture.check(
      view.padding(.vertical, Space.l), "\(name)-\(size == .large ? "usual" : "largest")",
      size: size, hasField: hasField, hasMenu: hasMenu)
    #expect(problems.isEmpty, "\(problems.joined(separator: "\n"))")
  }

  @Test(arguments: Self.sizes) func thePages(size: DynamicTypeSize) {
    var state = Wiki.State()
    state.offered = WikiOffer(
      kinds: [.mail, .slack, .said, .added, .found], adds: [.slack],
      title: "Your wiki could take in Slack too",
      why: "What people write to you there goes on their pages. A model reads it at night.")
    let answer = Wiki.all(state)
    let view = VStack(alignment: .leading, spacing: Space.l) {
      WikiState(answer: answer) { _ in }
      WikiRows(answer: answer, isSearch: false, now: Self.now) { _ in
      } source: { _ in
      }
    }
    // A menu of several lines is measured too low before it stands in its window, so the largest letters get a height.
    .frame(height: size.isAccessibilitySize ? 2400 : nil, alignment: .top)
    expectAlike("wiki-pages", size, view, hasMenu: true)
  }

  @Test(arguments: Self.sizes) func aPage(size: DynamicTypeSize) {
    let page = Wiki.page(.init())
    let view = VStack(alignment: .leading, spacing: Space.l) {
      WikiPageHead(page: page, now: Self.now)
      WikiPageBody(
        page: page, now: Self.now, canPurge: true, isIdle: true, opened: .constant("wln_1")
      ) { _ in }
    }
    expectAlike("wiki-page", size, view)
  }

  @Test(arguments: Self.sizes) func aPageThatHidesLines(size: DynamicTypeSize) {
    var state = Wiki.State()
    (state.forgotten, state.isOwners) = (["tmb_1": "wsr_1"], true)
    let page = Wiki.page(state)
    let view = VStack(alignment: .leading, spacing: Space.l) {
      WikiPageHead(page: page, now: Self.now)
      WikiPageBody(
        page: page, now: Self.now, canPurge: true, isIdle: true, opened: .constant(nil)
      ) { _ in }
    }
    expectAlike("wiki-hidden", size, view)
  }

  @Test(arguments: Self.sizes) func aSource(size: DynamicTypeSize) {
    expectAlike("wiki-source", size, WikiSourceBody(source: Wiki.source, now: Self.now) { _ in })
  }

  @Test(arguments: Self.sizes) func whatIsAsked(size: DynamicTypeSize) {
    let view = Asking(
      ask: .start, words: "Harbor",
      problem: "This page was forgotten. Take that back, or remove it for good and start again.")
    expectAlike("wiki-ask", size, view, hasField: true)
  }
  private struct Asking: View {
    let ask: WikiAsk
    @State var words: String
    let problem: String?
    @FocusState private var isTyping: Bool
    var body: some View {
      WikiAskWords(ask: ask, words: $words, isTyping: $isTyping, problem: problem, note: nil)
        .padding(.horizontal, Space.page)
    }
  }

  @Test(arguments: Self.sizes) func whatItLearned(size: DynamicTypeSize) {
    let view = VStack(alignment: .leading, spacing: 0) {
      ForEach(Array(Self.learnt.enumerated()), id: \.offset) { _, row in
        LearntRowView(row: row, now: Self.now) { nil }
      }
    }
    expectAlike("learnt", size, view)
  }
}

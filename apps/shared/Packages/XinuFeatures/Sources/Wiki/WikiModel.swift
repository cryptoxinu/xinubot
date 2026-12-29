import Foundation
import Observation
import XinuCards
import XinuProtocol
import XinuStore
import XinuSync

/// What was just taken out here, with what brings it back.
struct WikiRemoval: Equatable {
  let words: String
  let undo: TombstoneId
}

extension Workspace {
  /// A change on the wiki of a space. It needs the live link and is never queued.
  fileprivate func wiki<A: Decodable & Sendable>(
    _ method: String, _ path: String, _ body: JSONObject
  ) async throws -> A {
    try await now(
      Mutation(kind: .other, route: "\(method) /wiki/\(path)", body: body), reading: A.self)
  }

  /// The wiki has no route of its own for this: a page, a source and a line are forgotten like everything else.
  fileprivate func forget(wiki ref: String, _ words: String) async throws -> WikiRemoval {
    let answer: TombstoneAnswer = try await now(
      Mutation(
        kind: .other, route: "POST /memory/forget",
        body: ["refs": .array([.string(ref)]), "reason": .string("In the wiki")]),
      reading: TombstoneAnswer.self)
    return WikiRemoval(words: words, undo: answer.tombstoneId)
  }

  fileprivate func bringBack(wiki undo: TombstoneId) async throws {
    let _: TombstoneAnswer = try await now(
      Mutation(kind: .other, route: "POST /memory/forget", body: ["undo": .string(undo)]),
      reading: TombstoneAnswer.self)
  }
}

/// The wiki of a space: whether it is kept and from what, its pages, and what lies on none yet. It is read while the page
/// is there and kept nowhere on this device.
@MainActor @Observable
final class WikiModel {
  struct Asked: Equatable, Sendable {
    var space: Slug
    var words = ""
    fileprivate var search: String { words.trimmingCharacters(in: .whitespacesAndNewlines) }
  }

  var asked: Asked
  private(set) var answer: WikiAnswer?
  private(set) var problem: String?
  private(set) var isBusy = false
  private var answered: Asked?
  let workspace: Workspace
  let stage: Stage

  init(_ workspace: Workspace, _ stage: Stage, space: Slug) {
    (self.workspace, self.stage, asked) = (workspace, stage, Asked(space: space))
  }

  /// What is shown is of this space. That of another one never stands under its name.
  var shown: WikiAnswer? { answered?.space == asked.space ? answer : nil }
  var isAnswered: Bool { answered == asked }
  var isSearch: Bool { answered?.search.isEmpty == false }

  func read() async {
    let asked = asked
    do {
      let new: WikiAnswer = try await workspace.load(
        ReadPath.path(
          "/wiki/\(asked.space)", ["q": asked.search.isEmpty ? nil : asked.search]))
      guard asked == self.asked else { return }
      (answer, answered, problem) = (new, asked, nil)
    } catch is CancellationError {} catch {
      if asked == self.asked { problem = Words.problem(error) }
    }
  }

  // MARK: What it is kept from

  /// The sheet shows what the Mac wrote down of it. Reading less holds at once.
  func keep(from kinds: [WikiKind]) async {
    await change(
      kinds.isEmpty
        ? .null
        : .object([
          "v": .integer(1), "kinds": .array(kinds.map { .string($0.rawValue) }),
        ]))
  }

  private func change(_ value: JSONValue) async {
    await work { [self] in
      let staged = try await workspace.stage([
        .object([
          "kind": .string("thing_setting"), "key": .string("wiki.\(asked.space)"), "value": value,
        ])
      ])
      guard staged.inForce != true else { return await read() }
      await stage.perform(.sign(.owner(OwnerAsk.policy(staged))), card: nil)
    }
  }

  /// It is not offered again.
  func decline(_ offer: WikiOffer) async {
    await work { [self] in
      let _: WikiOfferAnswer = try await workspace.wiki(
        "POST", "\(asked.space)/offer",
        ["kinds": .array(offer.adds.map { .string($0.rawValue) })])
      await read()
    }
  }

  private func work(_ act: () async throws -> Void) async {
    guard !isBusy else { return }
    isBusy = true
    defer { isBusy = false }
    do { try await act() } catch is CancellationError {} catch {
      stage.problem = WikiWords.problem(error)
    }
  }

  // MARK: What the owner adds

  func start(_ name: String) async throws -> WikiPageId {
    let made: WikiPageAnswer = try await workspace.wiki(
      "POST", "\(asked.space)/pages", ["name": .string(name)])
    await read()
    return made.pageId
  }

  func bringBack(_ undo: TombstoneId) async throws {
    try await workspace.bringBack(wiki: undo)
    await read()
  }
}

/// One page of the wiki, with what the owner does on it.
@MainActor @Observable
final class WikiPageModel {
  private(set) var page: WikiPageView?
  private(set) var isGone = false
  private(set) var problem: String?
  private(set) var removed: WikiRemoval?
  private(set) var isBusy = false
  let id: WikiPageId
  let space: Slug
  let workspace: Workspace
  let stage: Stage

  init(_ id: WikiPageId, in space: Slug, _ workspace: Workspace, _ stage: Stage) {
    (self.id, self.space, self.workspace, self.stage) = (id, space, workspace, stage)
  }

  func read() async {
    do {
      page = try await workspace.load("/wiki/\(space)/pages/\(id)")
      (isGone, problem) = (false, nil)
    } catch is CancellationError {
    } catch DaemonError.refused(let body) where body.code == .notFound {
      (page, isGone, problem) = (nil, true, nil)
    } catch { problem = Words.problem(error) }
  }

  func source(_ id: WikiSourceId) -> WikiSourceRow? { page?.sources.first { $0.id == id } }

  // MARK: Changing

  /// From now on it is the owner's, and no bot writes over it.
  func correct(_ line: WikiLine, to words: String) async throws {
    guard let page else { return }
    do {
      let _: WikiLineAnswer = try await workspace.wiki(
        "PUT", "\(space)/pages/\(id)/lines/\(line.id)",
        ["rev": .integer(Int64(page.rev)), "text": .string(words)])
    } catch {
      // The page as it is now lies under the sheet when the owner looks again.
      await read()
      throw error
    }
    await read()
  }

  func change(_ field: String, _ value: String) async throws {
    let _: WikiPageAnswer = try await workspace.wiki(
      "POST", "\(space)/pages", ["pageId": .string(id), field: .string(value)])
    await read()
  }

  func become(_ kind: WikiPageKind) async {
    await work { [self] in try await change("kind", kind.rawValue) }
  }

  func forget(_ line: WikiLine) async {
    await take(line.id, "Line taken out")
  }
  func forgetPage() async { await take(id, "Page taken out") }

  private func take(_ ref: String, _ words: String) async {
    await work { [self] in
      removed = try await workspace.forget(wiki: ref, words)
      await read()
    }
  }

  /// What was taken out here last, or a source that was forgotten some time.
  func bringBack(_ undo: TombstoneId) async {
    await work { [self] in
      try await workspace.bringBack(wiki: undo)
      if removed?.undo == undo { removed = nil }
      await read()
    }
  }

  private func work(_ act: () async throws -> Void) async {
    guard !isBusy else { return }
    isBusy = true
    defer { isBusy = false }
    do { try await act() } catch is CancellationError {} catch {
      stage.problem = WikiWords.problem(error)
    }
  }
}

/// One source as it reads now where it came from.
@MainActor @Observable
final class WikiSourceModel {
  private(set) var source: WikiSourceView?
  /// Where it can be put: the pages of the space that do not have it yet.
  private(set) var others: [WikiRow] = []
  private(set) var isGone = false
  private(set) var problem: String?
  private(set) var removed: WikiRemoval?
  private(set) var isBusy = false
  let id: WikiSourceId
  let space: Slug
  let workspace: Workspace
  let stage: Stage

  init(_ id: WikiSourceId, in space: Slug, _ workspace: Workspace, _ stage: Stage) {
    (self.id, self.space, self.workspace, self.stage) = (id, space, workspace, stage)
  }

  func read() async {
    do {
      let new: WikiSourceView = try await workspace.load("/wiki/\(space)/sources/\(id)")
      (source, isGone, problem) = (new, false, nil)
      guard new.canBePlaced else {
        others = []
        return
      }
      let all: WikiAnswer = try await workspace.load("/wiki/\(space)")
      others = all.pages.filter { page in !new.pages.contains { $0.id == page.id } }
    } catch is CancellationError {
    } catch DaemonError.refused(let body) where body.code == .notFound {
      (source, isGone, problem) = (nil, true, nil)
    } catch { problem = Words.problem(error) }
  }

  func put(on page: WikiPageId) async {
    await work { [self] in
      let _: WikiSourceAnswer = try await workspace.wiki(
        "POST", "\(space)/sources", ["source": .string(id), "pages": .array([.string(page)])])
      await read()
    }
  }

  func forget() async {
    await work { [self] in
      removed = try await workspace.forget(wiki: id, "Taken out")
      await read()
    }
  }

  func bringBack() async {
    guard let removed else { return }
    await work { [self] in
      try await workspace.bringBack(wiki: removed.undo)
      self.removed = nil
      await read()
    }
  }

  private func work(_ act: () async throws -> Void) async {
    guard !isBusy else { return }
    isBusy = true
    defer { isBusy = false }
    do { try await act() } catch is CancellationError {} catch {
      stage.problem = WikiWords.problem(error)
    }
  }
}

/// A file or a web page that the owner adds by hand, on a page or on none yet.
struct WikiAdding: Sendable {
  let space: Slug
  var page: WikiPageId?
  let workspace: Workspace

  @MainActor func file(_ picked: URL) async throws -> WikiSourceAnswer {
    let sha = try await workspace.handOver(picked)
    return try await add(["blob": .string(sha), "name": .string(picked.lastPathComponent)])
  }

  @MainActor func address(_ words: String) async throws -> WikiSourceAnswer {
    try await add(["url": .string(WikiWords.address(words))])
  }

  @MainActor private func add(_ what: JSONObject) async throws -> WikiSourceAnswer {
    var body = what
    if let page { body["pages"] = .array([.string(page)]) }
    return try await workspace.wiki("POST", "\(space)/sources", body)
  }
}

extension WikiSourceView {
  /// Only what the owner added goes on a page by their hand. The rest is linked by who wrote it.
  var canBePlaced: Bool { state == .present && [.added, .found].contains(kind) }
}

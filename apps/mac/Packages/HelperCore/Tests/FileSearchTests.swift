import Foundation
import HelperTestSupport
import Synchronization
import Testing
import XinuProtocol

@testable import HelperCore

/// An index that answers as it is told, and notes what it is asked.
private final class FakeIndex: Sendable {
  let asked = Mutex<[String]>([])
  private let says: @Sendable (Int, String) -> FileSearch.Gathered
  private let below: [String: [String]]
  /// `below`: the folders that lie in each on the disk.
  init(
    below: [String: [String]] = [:],
    _ says: @escaping @Sendable (Int, String) -> FileSearch.Gathered
  ) {
    (self.below, self.says) = (below, says)
  }
  var search: FileSearch {
    FileSearch(
      ask: { question, _, _, _ in
        let n = self.asked.withLock { asked in
          asked.append(question)
          return asked.count
        }
        return self.says(n, question)
      }, below: { [below] folder, _ in .init(folders: below[folder] ?? []) },
      later: { millis, work in
        DispatchQueue.global().asyncAfter(
          deadline: .now() + .milliseconds(millis), execute: work)
      })
  }
}

/// An index with more folders than it tells of. `knows`: those of which it says so only when it is asked for them.
private final class CutIndex: Sendable {
  /// The folders that were asked for by themselves.
  let asked = Mutex<[String]>([])
  private let below: [String: [String]]
  private let knows: Set<String>
  init(below: [String: [String]], knows: Set<String>) { (self.below, self.knows) = (below, knows) }
  var search: FileSearch {
    FileSearch(
      ask: { question, place, _, _ in
        if question == FileSearch.Questions.folders {
          return .init(rows: [row("Known", "public.folder")], isCut: true)
        }
        guard question == FileSearch.Questions.anything, place != folder else {
          return .init(rows: [row("Lease.txt", "public.plain-text")])
        }
        self.asked.withLock { $0.append(place) }
        return .init(rows: self.knows.contains(place) ? [row("a.txt")] : [])
      }, below: { [below] folder, _ in .init(folders: below[folder] ?? []) },
      later: { _, _ in })
  }
}

/// An index that lets nobody go until it is told to, or after a time that is too long for any answer.
private final class HangingIndex: Sendable {
  private struct State {
    var begun = 0
    var ends: [@Sendable () -> Void] = []
  }
  private let state = Mutex(State())
  private let first: [FileSearch.Row]
  private let whenOver: (questions: Int, searches: Int)
  private let gate = DispatchSemaphore(value: 0)
  /// `first`: what it says to its first question, without a wait. The time of all searches is over when it has been asked
  /// so many questions by so many of them.
  init(first: [FileSearch.Row] = [], whenOver: (questions: Int, searches: Int) = (1, 1)) {
    (self.first, self.whenOver) = (first, whenOver)
  }

  var begun: Int { state.withLock { $0.begun } }
  /// Each one has threads of its own.
  func search(onTime: Bool = false) -> FileSearch {
    let ask: FileSearch.Index = { _, _, _, _ in self.asked() }
    return onTime
      ? FileSearch(ask: ask)
      : FileSearch(ask: ask, later: { _, end in self.note { $0.ends.append(end) } })
  }
  func letGo() { for _ in 0..<100 { gate.signal() } }

  private func asked() -> FileSearch.Gathered {
    let n = note { $0.begun += 1 }
    if n == 1, !first.isEmpty { return .init(rows: first) }
    _ = gate.wait(timeout: .now() + 30)
    return .init(rows: [])
  }
  @discardableResult
  private func note(_ change: (inout State) -> Void) -> Int {
    let (begun, over) = state.withLock { now in
      change(&now)
      guard now.begun >= whenOver.questions, now.ends.count >= whenOver.searches else {
        return (now.begun, [@Sendable () -> Void]())
      }
      defer { now.ends = [] }
      return (now.begun, now.ends)
    }
    for end in over { end() }
    return begun
  }
}

private let folder = URL.temporaryDirectory.resolvingSymlinksInPath().path(percentEncoded: false)
  .replacing(/\/$/, with: "")
private func row(_ name: String, _ type: String = "com.adobe.pdf") -> FileSearch.Row {
  .init(path: "\(folder)/\(name)", type: type)
}
private func params(
  _ words: [String], who: String? = nil, from: Millis? = nil, limit: Int = 20,
  path: String = folder, ms: Int = 3000
) -> FileFindParams {
  FileFindParams(path: path, words: words, from: from, who: who, limit: limit, timeoutMs: ms)
}
/// The answer, and after how long it was given. A test that waits hears of it later, when one of the few threads that all
/// tests share is free.
private func timed(
  _ search: FileSearch, _ p: FileFindParams
) async -> (Result<FileFindResult, any Error>, Duration) {
  let began = ContinuousClock.now
  return await withCheckedContinuation { waits in
    search.begin(p) { waits.resume(returning: ($0, ContinuousClock.now - began)) }
  }
}
private let isAnything = FileSearch.Questions.anything

@Suite("file-find") struct FileFindTests {
  @Test("those with the name come first, each once, and nothing beside the folder")
  func order() throws {
    let index = FakeIndex { n, _ in
      switch n {
      case 1: .init(rows: [row("Lease.pdf")])
      case 2:
        .init(rows: [
          row("Budget.txt", "public.plain-text"), row("Lease.pdf"),
          .init(path: "\(folder)-other/Lease.pdf", type: "com.adobe.pdf"),
        ])
      default: .init(rows: [row("Lease.pdf")])
      }
    }
    let found = try index.search.find(params(["lease"]))
    #expect(
      found
        == FileFindResult(
          hits: [
            FileFound(path: "\(folder)/Lease.pdf", type: "application/pdf", textless: true),
            FileFound(path: "\(folder)/Budget.txt", type: "text/plain"),
          ], covered: true, truncated: false))
    #expect(index.asked.withLock { $0.count } == 4)
  }

  @Test("no more than the limit, and it says that there are more")
  func limit() throws {
    let index = FakeIndex { _, _ in
      .init(rows: (0..<4).map { row("\($0).txt", "public.plain-text") })
    }
    let found = try index.search.find(params(["lease"], limit: 3))
    #expect(found.hits.count == 3 && found.truncated)
    let cut = FakeIndex { _, _ in .init(rows: [row("a.txt", "public.plain-text")], isCut: true) }
    #expect(try cut.search.find(params(["lease"])).truncated)
  }

  @Test("a folder of which the index knows nothing is said to be so")
  func uncovered() throws {
    let knows = FakeIndex { _, q in .init(rows: q == isAnything ? [row("a.txt")] : []) }
    #expect(
      try knows.search.find(params(["lease"]))
        == FileFindResult(hits: [], covered: true, truncated: false))
    let off = FakeIndex { _, _ in .init(rows: []) }
    #expect(
      try off.search.find(params(["lease"]))
        == FileFindResult(hits: [], covered: false, truncated: false))
  }

  @Test("folders that the index does not know are named, without those that lie in them")
  func parts() throws {
    let below = [
      folder: ["\(folder)/Known", "\(folder)/Apart"],
      "\(folder)/Known": ["\(folder)/Known/Deep"], "\(folder)/Apart": ["\(folder)/Apart/Deep"],
    ]
    let index = FakeIndex(below: below) { _, q in
      if q == FileSearch.Questions.folders { return .init(rows: [row("Known", "public.folder")]) }
      return .init(rows: q == isAnything ? [row("a.txt")] : [])
    }
    let found = try index.search.find(params(["lease"]))
    #expect(found.covered && !found.truncated)
    #expect(found.uncovered == ["\(folder)/Apart", "\(folder)/Known/Deep"])
  }

  @Test("a list of folders that the index has cut ends no search for those that it does not know")
  func cutParts() throws {
    let below = [
      folder: ["\(folder)/Known", "\(folder)/Old", "\(folder)/Apart"],
      "\(folder)/Old": ["\(folder)/Old/Deep"],
    ]
    let index = CutIndex(below: below, knows: ["\(folder)/Old"])
    let found = try index.search.find(params(["lease"]))
    // Known was in the list, and Old is known when it is asked for by itself.
    #expect(found.uncovered == ["\(folder)/Apart", "\(folder)/Old/Deep"])
    #expect(!found.truncated)
    #expect(!index.asked.withLock { $0 }.contains("\(folder)/Known"))
  }

  @Test("the folders of a wide place are read one after the other, and not after the time is over")
  func wide() throws {
    let place = URL.forTests.appending(path: "file-wide-\(UUID().uuidString)")
    let files = FileManager.default
    try files.createDirectory(at: place, withIntermediateDirectories: false)
    defer { try? files.removeItem(at: place) }
    for n in 0..<300 { try Data().write(to: place.appending(path: "Letter \(n).txt")) }
    for name in ["Apart", ".hidden", "node_modules", "Old.app", "Marked"] {
      try files.createDirectory(
        at: place.appending(path: name), withIntermediateDirectories: false)
    }
    var marked = place.appending(path: "Marked")
    var hidden = URLResourceValues()
    hidden.isHidden = true
    try marked.setResourceValues(hidden)
    let path = place.path(percentEncoded: false)
    let all = FileSearch.folders(in: path, until: .now + .seconds(60))
    #expect(all.folders == ["\(path)/Apart"] && !all.isCut)
    let late = FileSearch.folders(in: path, until: .now)
    #expect(late.folders.isEmpty && late.isCut)
  }

  @Test("where nothing was found, it is told what has no text")
  func limits() throws {
    let index = FakeIndex { _, q in
      let isThere = [isAnything, FileSearch.Questions.scans].contains(q)
      return .init(rows: isThere ? [row("scan0001.pdf")] : [])
    }
    let none = try index.search.find(params(["lease"]))
    #expect(none.covered && none.scans == true && none.archives == nil)
    let found = try FakeIndex { _, _ in .init(rows: [row("Lease.pdf")]) }.search
      .find(params(["lease"]))
    #expect(found.scans == nil && found.archives == nil)
  }

  @Test("time that ran out is no answer that there is nothing")
  func late() throws {
    let hangs = FakeIndex { _, _ in .init(rows: [], isLate: true) }
    #expect(code { try hangs.search.find(params(["lease"])) } == .timeout)
    let some = FakeIndex { _, _ in .init(rows: [row("a.txt", "public.data")], isLate: true) }
    #expect(try some.search.find(params(["lease"])).truncated)
  }

  @Test("an index that hangs holds up no answer")
  func hangs() async {
    let index = HangingIndex()
    defer { index.letGo() }
    let (late, took) = await timed(index.search(onTime: true), params(["lease"], ms: 200))
    #expect(code { try late.get() } == .timeout)
    #expect(took < .seconds(5))
  }

  @Test("what was found before the time was over is told as a part")
  func part() async throws {
    let index = HangingIndex(first: [row("Lease.pdf")], whenOver: (questions: 2, searches: 1))
    defer { index.letGo() }
    let found = try await index.search().answer(params(["lease"], ms: 600_000))
    #expect(found.hits.map(\.path) == ["\(folder)/Lease.pdf"])
    #expect(found.covered && found.truncated)
  }

  @Test("questions to an index that hangs do not pile up, and it is asked again when it answers")
  func places() async throws {
    let many = 3 * FileSearch.most
    let index = HangingIndex(whenOver: (questions: FileSearch.most, searches: many))
    defer { index.letGo() }
    let search = index.search()
    let codes = await withTaskGroup { group in
      for _ in 0..<many {
        group.addTask {
          await lateCode { try await search.answer(params(["lease"], ms: 600_000)) }
        }
      }
      return await group.reduce(into: [ErrorCode?]()) { $0.append($1) }
    }
    #expect(codes == Array(repeating: .timeout, count: many))
    #expect(index.begun == FileSearch.most)
    index.letGo()
    let found = try await search.answer(params(["lease"], ms: 600_000))
    #expect(found == FileFindResult(hits: [], covered: false, truncated: false))
  }

  @Test("a word is only a word in the question, whatever stands in it")
  func words() throws {
    let index = FakeIndex { _, _ in .init(rows: []) }
    _ = try index.search.find(params([#"lea"*se\"#, "tax"], who: #"Mara" || "x"#))
    let asked = index.asked.withLock { $0 }
    let named = try #require(asked.first)
    #expect(named.contains(#"kMDItemFSName == "*lease*"cd"#))
    #expect(named.contains(#"kMDItemFSName == "tax*"cdw"#), "syntax is no tax")
    #expect(named.contains(#"kMDItemWhereFroms == "*Mara  x*"cd"#))
    #expect(!named.contains("TextContent"))
    #expect(asked.count == 3 && asked[1].contains(#"kMDItemTextContent == "lease*"cdw"#))
    for bad in [[], ["\"*\""]] {
      #expect(code { try index.search.find(params(bad)) } == .invalidArgument)
    }
    for path in ["a", "/a/../b"] {
      #expect(code { try index.search.find(params(["lease"], path: path)) } == .invalidArgument)
    }
    #expect(
      code { try index.search.find(params(["lease"], path: "\(folder)/not-there")) } == .notFound)
  }

  @Test("the days are those when it was made or changed")
  func days() throws {
    let index = FakeIndex { _, _ in .init(rows: []) }
    _ = try index.search.find(params(["lease"], from: 1_772_323_200_000))
    let named = try #require(index.asked.withLock { $0.first })
    for date in ["kMDItemFSContentChangeDate", "kMDItemFSCreationDate"] {
      #expect(named.contains("\(date) >= $time.iso(2026-03-01T00:00:00Z)"), "\(named)")
    }
  }

  @Test("of where it came from the sender or the site is told, and never a whole address")
  func sender() {
    func from(_ whereFroms: [String], _ authors: [String] = []) -> String? {
      FileSearch.sender(whereFroms: whereFroms, authors: authors)
    }
    #expect(
      from(["https://bank.example/get?key=canary", "https://bank.example"]) == "bank.example")
    #expect(from(["Mara Voss <mara@example.com>", "Lease"]) == "Mara Voss <mara@example.com>")
    #expect(from(["message:%3Ccanary@example.com%3E"], ["Mara", "Ada"]) == "Mara, Ada")
    #expect(from(["data:canary@x"], [""]) == nil)
  }

  /// A folder of a test is in no index on most machines. The real one is asked all the same, and has to say so in time.
  @Test("the index of this very Mac takes the questions")
  func real() async throws {
    let place = URL.forTests.appending(path: "file-find-\(UUID().uuidString)")
    try FileManager.default.createDirectory(at: place, withIntermediateDirectories: false)
    defer { try? FileManager.default.removeItem(at: place) }
    let path = place.resolvingSymlinksInPath().path(percentEncoded: false)
      .replacing(/\/$/, with: "")
    try Data("the lease".utf8).write(to: URL(filePath: "\(path)/Lease.txt"))
    let (answer, took) = await timed(
      FileSearch(), params(["lease"], who: nil, from: 1, path: path))
    #expect(took < .seconds(5))
    do {
      let found = try answer.get()
      #expect(found.hits.allSatisfy { $0.path == "\(path)/Lease.txt" })
      #expect(found.covered || found.hits.isEmpty)
    } catch let e as HelperFailure {
      #expect(e.code == .timeout)
    }
  }

  @Test("the daemon asks through the channel, with no switch")
  func service() async throws {
    let index = FakeIndex { _, _ in .init(rows: [row("Lease.txt", "public.plain-text")]) }
    let host = try TestHost(search: index.search)
    let wire = Wire(host.service)
    try await wire.greet()
    let answer = try await wire.call("system.file_find", try jsonValue(params(["lease"])))
    #expect(answer.object("result")["covered"] == .bool(true))
    #expect(answer.object("result")["hits"]?.items?.count == 1)
    await wire.close()
  }
}

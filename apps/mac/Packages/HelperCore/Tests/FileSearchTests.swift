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
  init(_ says: @escaping @Sendable (Int, String) -> FileSearch.Gathered) { self.says = says }
  var search: FileSearch {
    FileSearch { question, _, _, _ in
      let n = self.asked.withLock { asked in
        asked.append(question)
        return asked.count
      }
      return self.says(n, question)
    }
  }
}

private let folder = URL.temporaryDirectory.resolvingSymlinksInPath().path(percentEncoded: false)
  .replacing(/\/$/, with: "")
private func row(_ name: String, _ type: String = "com.adobe.pdf") -> FileSearch.Row {
  .init(path: "\(folder)/\(name)", type: type)
}
private func params(
  _ words: [String], who: String? = nil, from: Millis? = nil, limit: Int = 20, path: String = folder
) -> FileFindParams {
  FileFindParams(path: path, words: words, from: from, who: who, limit: limit, timeoutMs: 3000)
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
    #expect(index.asked.withLock { $0.count } == 3)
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

  @Test("time that ran out is no answer that there is nothing")
  func late() throws {
    let hangs = FakeIndex { _, _ in .init(rows: [], isLate: true) }
    #expect(code { try hangs.search.find(params(["lease"])) } == .timeout)
    let some = FakeIndex { _, _ in .init(rows: [row("a.txt", "public.data")], isLate: true) }
    #expect(try some.search.find(params(["lease"])).truncated)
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
  func real() throws {
    let place = URL.forTests.appending(path: "file-find-\(UUID().uuidString)")
    try FileManager.default.createDirectory(at: place, withIntermediateDirectories: false)
    defer { try? FileManager.default.removeItem(at: place) }
    let path = place.resolvingSymlinksInPath().path(percentEncoded: false)
      .replacing(/\/$/, with: "")
    try Data("the lease".utf8).write(to: URL(filePath: "\(path)/Lease.txt"))
    let began = ContinuousClock.now
    do {
      let found = try FileSearch().find(params(["lease"], who: nil, from: 1, path: path))
      #expect(found.hits.allSatisfy { $0.path == "\(path)/Lease.txt" })
      #expect(found.covered || found.hits.isEmpty)
    } catch let e as HelperFailure {
      #expect(e.code == .timeout)
    }
    #expect(ContinuousClock.now - began < .seconds(5))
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

import Foundation
import Testing
import XinuDemo
import XinuProtocol
import XinuSync

@testable import XinuFeatures

/// The log of what was done, and the days on which something stops, on the page of the Mac.
@MainActor @Suite("phone.log") struct LogTests {
  private func opened(
    _ count: Int, page: Int = 200, _ body: @Sendable (Int) -> JSONObject = { _ in [:] }
  )
    async throws -> (Demo, LogReader)
  {
    let (demo, workspace) = try await open()
    let bodies = (0..<count).map(body)
    await demo.daemon.set {
      $0.audit = []
      $0.auditPage = page
      for body in bodies { $0.note("decision", body) }
    }
    return (demo, LogReader(workspace: workspace))
  }

  @Test func theNewestStandsFirstAndOlderOnesFollow() async throws {
    let (_, log) = try await opened(450)
    await log.look(for: "", kind: nil)
    #expect(log.entries.first?.n == 450 && log.entries.count == 200)
    #expect(!log.isAtTheStart && log.problem == nil)
    await log.more()
    await log.more()
    #expect(log.entries.map(\.n) == Array((1...450).reversed()), "each once, and none is left out")
    #expect(log.isAtTheStart)
  }

  /// The Mac gives a piece in pages, and a piece is whole only with all of them.
  @Test func aPieceOfManyPagesIsReadWhole() async throws {
    let (_, log) = try await opened(130, page: 50)
    await log.look(for: "", kind: nil)
    #expect(log.entries.map(\.n) == Array((1...130).reversed()))
  }

  @Test func whatIsRareIsFoundFarBack() async throws {
    let (demo, log) = try await opened(3000) { $0 == 4 ? ["tool": .string("calendar")] : [:] }
    await log.look(for: "calendar", kind: nil)
    #expect(log.entries.map(\.n) == [5] && log.isAtTheStart)
    #expect(await demo.daemon.seen.filter { $0.path.hasPrefix("/audit?") }.count < 10)
    await log.look(for: "nothing like it", kind: nil)
    #expect(log.entries.isEmpty && log.isAtTheStart && log.hasLooked)
  }

  @Test func oneKindAlone() async throws {
    let (demo, log) = try await opened(3)
    await demo.daemon.set {
      $0.note("search", ["query": .string("a decision")])
      $0.note("restore")
      $0.note("restore.seen")
    }
    await log.look(for: "", kind: "decision")
    #expect(log.entries.map(\.kind) == ["decision", "decision", "decision"])
    await log.look(for: "", kind: "restore")
    #expect(log.entries.map(\.kind) == ["restore"])
    await log.look(for: "decision", kind: "search")
    #expect(log.entries.map(\.kind) == ["search"])
  }

  @Test func sentIsOneViewOfTheLog() async throws {
    let (demo, log) = try await opened(2, page: 1)
    await demo.daemon.set {
      $0.sent = [2, 1].map {
        SentItem(
          id: String($0), space: "personal", bot: "home", threadId: "talk", what: "note \($0)",
          recipient: "Pat", at: $0, authority: "You approved it", result: "Sent")
      }
    }
    await log.look(for: "", kind: "sent")
    #expect(log.sent.map(\.id) == ["2"] && !log.isAtTheStart)
    await log.more()
    #expect(log.sent.map(\.id) == ["2", "1"] && log.isAtTheStart)
    await demo.daemon.set { $0.sent[0].result = "Checked" }
    await log.refreshSent()
    #expect(log.sent.first?.result == "Checked" && log.sent.count == 2)
    await log.look(for: "note 1", kind: "sent")
    #expect(log.sent.map(\.id) == ["1"])
    await log.look(for: "", kind: nil)
    #expect(log.sent.isEmpty && !log.entries.isEmpty)
  }

  @Test func aMentionLoadsEveryPartIntoTheAttachment() async throws {
    let (demo, workspace) = try await open()
    let bytes = Data("all the bytes".utf8)
    await demo.daemon.set { $0.sharedFiles["May/a+b.txt"] = ("personal", "papers", "1", bytes) }
    let file = MentionedFile.shared(
      FolderMatch(
        folderId: "papers", label: "Papers", file: "May/a+b.txt", size: bytes.count, modifiedAt: 0,
        version: "1"))
    let picked = try await file.item(in: "personal", workspace: workspace).load()
    #expect(picked.data == bytes && picked.name == "a+b.txt")
    await demo.daemon.set { $0.replacedAfterFirstPart = Data(repeating: 65, count: bytes.count) }
    let mixed = try? await file.item(in: "personal", workspace: workspace).load()
    #expect(mixed == nil)
    await demo.daemon.set {
      $0.replacedAfterFirstPart = nil
      $0.sharedFiles["May/a+b.txt"] = ("personal", "papers", "2", bytes)
    }
    let stale = try? await file.item(in: "personal", workspace: workspace).load()
    #expect(stale == nil)
    await demo.daemon.set { $0.sharedFiles["May/a+b.txt"] = ("personal", "other", "1", bytes) }
    let withdrawn = try? await file.item(in: "personal", workspace: workspace).load()
    #expect(withdrawn == nil)
  }

  @Test func versionsAreDistinctAndReachableBeyondNine() {
    let files = (1...11).map { n in
      MentionedFile.shared(
        FolderMatch(
          folderId: "papers", label: "Papers", file: "same.txt", size: n, modifiedAt: n * 1000,
          version: String(n)))
    }
    #expect(MentionedFile.page(files, 0).count == 9)
    #expect(MentionedFile.page(files, 1).count == 2)
    #expect(files[0].details != files[1].details)
  }

  // MARK: In words

  private func line(_ kind: String, _ body: JSONObject) -> LogLine {
    LogLine(
      AuditEntry(
        n: 1, prevHash: "", hash: "", kind: kind, body: .object(body), bodyDigest: "", at: 0),
      bots: ["run_1": "poppy"])
  }

  @Test func anEntrySaysWhoWhatAndWhy() {
    let asked = line(
      "decision",
      [
        "runId": .string("run_1"), "tool": .string("calendar"), "operation": .string("create"),
        "answer": .string("ask"), "rules": .array([.string("mode.ask"), .string("mode.ask")]),
      ])
    #expect(asked.title == "Create an event" && asked.bot == "poppy")
    #expect(asked.result == "Your rules asked you")
    #expect(asked.rule == "The bot asks before it does something")
    #expect(
      asked.line({ $0.uppercased() }, at: "9:12")
        == "9:12 · POPPY · Your rules asked you · The bot asks before it does something")
    #expect(line("approval", ["decision": .string("never")]).result == "You said never")
    #expect(
      line("receipt", ["state": .string("unconfirmed")]).result
        == "Nobody can say whether it happened")
    #expect(
      line("limit", ["limit": .string("day"), "ceilingMicro": .integer(5_000_000)]).result
        == "At most $5")
    #expect(line("policy", ["declined": .string("all")]).result == "You did not want it")
    #expect(line("policy", ["items": .array([.null, .null])]).result == "2 rules changed")
  }

  @Test func whatWasRemovedSaysSo() {
    let gone = line("approval", ["purged": .string("tmb_1")])
    #expect(gone.title == "Content removed" && gone.about == nil && gone.bot == nil)
  }

  /// A newer Mac writes kinds that nobody here knows.
  @Test func anUnknownKindIsShownByItsName() {
    #expect(line("moon_phase", [:]).title == "Moon phase")
    for (kind, _) in LogLine.kinds { #expect(!line(kind, [:]).title.isEmpty, "\(kind)") }
    #expect(line("limit", [:]).title == "What it may cost")
    #expect(!line("limit", ["limit": .string("")]).title.isEmpty)
  }

  /// The card on this device says what the act was about; the log itself holds only a digest.
  @Test func theCardSaysWhatItWasAbout() throws {
    let samples = Samples()
    let card = samples.card(samples.approval())
    guard case .approval(let approval) = card.body else { return }
    let entry = AuditEntry(
      n: 1, prevHash: "", hash: "", kind: "approval",
      body: .object(["actionId": .string(approval.actionId), "decision": .string("once")]),
      bodyDigest: "", at: 0)
    let said = LogLine(entry, cards: [approval.actionId: card])
    #expect(said.title == "Create an event" && said.about == "Home")
    #expect(LogLine(entry).title == "Something it wanted to do")
  }

  // MARK: Dates

  @Test func daysSayHowSoonAndWhere() throws {
    let now = try #require(
      Calendar.current.date(from: DateComponents(year: 2027, month: 3, day: 9, hour: 12)))
    func date(_ days: Double, _ kind: String = "build") -> DateRow {
      DateRow(
        kind: kind, name: "It", at: now.addingTimeInterval(days * 86_400).millis, action: "Do it.")
    }
    #expect(DateWords.isSoon(date(13.9), now: now) && !DateWords.isSoon(date(14.1), now: now))
    #expect(DateWords.day(date(0), now: now).hasPrefix("Today, "))
    #expect(DateWords.day(date(1), now: now).hasPrefix("Tomorrow, "))
    #expect(DateWords.day(date(3), now: now).hasPrefix("In 3 days, "))
    #expect(DateWords.day(date(-1), now: now).hasPrefix("Over since "))
    #expect(DateWords.way("connection")?.way == .surface(ConnectionsSurface.id))
    #expect(DateWords.way("something_new") == nil && DateWords.stops("something_new") == nil)
  }
}

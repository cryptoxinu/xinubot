import Foundation
import Look
import SwiftUI
import Testing
import XinuDemo
import XinuProtocol
import XinuStore
import XinuSync

@testable import XinuCards
@testable import XinuFeatures

/// What the bots may do without asking, in plain words, and the one tap that ends it.
@MainActor @Suite struct PermissionsTests {
  private static let now = Date(timeIntervalSince1970: 1_798_800_000)
  private let bots = [
    BotFace(slug: "poppy", name: "Poppy", shape: .egg, colour: .tomato),
    BotFace(slug: "atlas", name: "Atlas", shape: .drop, colour: .teal),
  ]

  private func words(
    _ grant: StandingGrants.Grant, taken: OutboxState? = nil, isLive: Bool = true
  ) -> PermissionWords {
    PermissionWords(grant, bots: bots, taken: taken, isLive: isLive, now: Self.now)
  }

  @Test func eachSaysWhoWhatWhereAndUntilWhen() throws {
    let all = Samples.permissions(now: Self.now)
    let mail = words(all[2])
    #expect(mail.title == "Poppy may send a message")
    #expect(mail.lines[0] == "To mara@example.com\nFrom me@example.com, in Personal.")
    #expect(mail.lines[1].hasPrefix("Until ") && mail.lines[1].hasSuffix("."))
    #expect(mail.lines[2] == "At most 20 times, used 3 so far.")
    #expect(mail.lines[3].hasPrefix("Also when the bot has read text from outside"))
    #expect(words(all[1]).title == "Atlas may act on a website")
    let calendar = words(all[0])
    #expect(calendar.lines[0] == "With Family calendar, in Personal.")
    #expect(calendar.lines.last == "On hold: your bots cannot use it right now.")
    // An id of the program is no word for a person.
    #expect(!all.map { words($0) }.contains { $0.lines.joined().contains("acc_") })
  }

  /// A term of a sheet says its numbers and all that it covers, and never an id.
  @Test func aTermOfASheetSaysHowFarItGoes() {
    let samples = Samples(now: Self.now)
    func said(_ body: GrantBody) -> PermissionWords {
      words(
        StandingGrants.Grant(
          id: "grt_1", notAfter: body.notAfter, body: .object(Samples.object(body)),
          place: "me@example.com"))
    }
    let mail = said(samples.mailTerm)
    #expect(
      mail.lines[0] == "To whoever wrote to you first\nFrom me@example.com, in Personal.")
    let all = mail.lines.joined(separator: "\n")
    #expect(all.contains("At most 10 a day."))
    #expect(all.contains("The same text to at most 5 people a day."))
    for condition in [Condition.firstContact, .invitation] {
      #expect(all.contains(GrantWords.sentence(condition)))
    }
    var many = samples.mailTerm
    for subject: Subject in [
      .people(PeopleClass(account: "acc_1", handles: ["m@a.example"])),
      .recipients(RecipientsSubject(account: "acc_1", handles: ["m@a.example"])),
      .domain(DomainClass(account: "acc_1", domain: "a.example")),
    ] {
      many.subject = subject
      #expect(said(many).lines[0].contains("a.example\nFrom me@example.com"))
      #expect(!said(many).lines.joined().contains("acc_"))
    }
  }

  /// What this device may not see, or cannot read, is still there and can still be ended.
  @Test func oneWithoutItsWordsIsShownToo() {
    let hidden = StandingGrants.Grant(
      id: "grt_1", notAfter: Self.now.millis + 1000, words: "A permission for one task.")
    #expect(words(hidden).title == "A permission for one task.")
    // Of work that is private to another device the Mac says neither until when nor how often.
    let elsewhere = StandingGrants.Grant(
      id: "grt_1", uses: nil, notAfter: nil, words: "A permission for work elsewhere.")
    #expect(words(elsewhere).title == "A permission for work elsewhere.")
    #expect(words(elsewhere).lines.isEmpty && words(elsewhere).step == .stands)
    let strange = StandingGrants.Grant(
      id: "grt_1", notAfter: Self.now.millis + 1000, body: .object(["v": .integer(9)]))
    #expect(words(strange).title.contains("cannot read"))
    #expect(words(strange).step == .stands)
  }

  /// Nobody reads that it ended before the Mac has heard it.
  @Test func takingBackSaysWhatIsTrue() throws {
    let grant = Samples.permissions(now: Self.now)[2]
    #expect(words(grant).after == nil)
    #expect(words(grant, taken: .queued).step == .goes)
    let away = words(grant, taken: .queued, isLive: false)
    #expect(away.step == .waits)
    #expect(try #require(away.after).hasPrefix("Not taken back yet."))
    #expect(try #require(away.after).hasSuffix("Until then your bots can still use it."))
    for state in [OutboxState.held, .refused, .expired] {
      let failed = words(grant, taken: state)
      #expect(failed.step == .notSent)
      #expect(try #require(failed.after).contains("The permission is still there"))
    }
  }

  @Test func oneTapEndsItOnTheMac() async throws {
    let (demo, workspace) = try await open()
    try await eventually("read") { workspace.permissions?.grants.count == 2 }
    let first = try #require(workspace.permissions?.grants.first?.id)
    try await workspace.takeBack(first)
    try await eventually("ended") {
      await !demo.daemon.settings.grants.contains { $0.id == first }
    }
    try await eventually("gone here") { workspace.permissions?.grants.count == 1 }
    #expect(demo.vault.state.withLock { $0.prompts.isEmpty })
  }

  // MARK: Pictures

  nonisolated private static let sizes: [DynamicTypeSize] =
    Size.target == Size.touch ? [.large, .accessibility5] : [.large]

  @Test(arguments: Self.sizes) func theyLookAsDrawn(size: DynamicTypeSize) {
    let all = Array(Samples.permissions(now: Self.now).reversed())
    let page = Permissions(
      grants: all, taken: [all[1].id: .queued, all[2].id: .refused], bots: bots, isLive: false,
      now: Self.now
    ) { _ in }
    let problems = LookPicture.check(
      page.padding(Space.l), "permissions-\(size == .large ? "usual" : "largest")", size: size)
    #expect(problems.isEmpty, "\(problems.joined(separator: "\n"))")
  }
}

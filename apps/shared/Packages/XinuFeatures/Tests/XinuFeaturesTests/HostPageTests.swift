import Foundation
import SwiftUI
import Testing
import XinuDemo
import XinuProtocol
import XinuSigning
import XinuStore

@testable import XinuCards
@testable import XinuFeatures
@testable import XinuSync

/// The Mac that is left alone, and a restart of it (L85b).
@MainActor @Suite("host.page") struct HostPageTests {
  private let now = Date(timeIntervalSince1970: 1_800_000_000)
  private var minute: Millis { 60_000 }

  private func restart(_ backAt: Millis) -> OwnerBody {
    .restart(
      OwnerRestart(expiresAt: 0, epoch: 0, deviceId: "", nonce: "", expectedBackAt: backAt))
  }

  @Test("restart.words: an announced restart is no trouble with the link, and only for so long")
  func theMacIsRestarting() {
    let back = now.millis + 10 * minute
    let words = { (link: LinkState, at: Date) in
      LinkWords.restarting(link, backAt: back, now: at)
    }
    let time = Words.moment(now.addingTimeInterval(600), now: now)
    // Early in a process SwiftUI calls two equal keys with a value in them unequal, so what they say is compared.
    let said: LocalizedStringKey = "Back about \(time). What you write is sent when it is there."
    for link in [LinkState.hostSilent(now), .daemonDown, .unreachable, .connecting] {
      #expect(words(link, now)?.title == "The Mac is restarting")
      #expect(words(link, now).map { String(describing: $0.words) } == String(describing: said))
    }
    // It is late, and then the silence has another reason.
    #expect(words(.daemonDown, now.addingTimeInterval(39 * 60)) != nil)
    #expect(words(.daemonDown, now.addingTimeInterval(41 * 60)) == nil)
    // It is there, or this device is the one without a way.
    for link in [LinkState.live, .paused, .noInternet, .notVerified] {
      #expect(words(link, now) == nil)
    }
    #expect(LinkWords.restarting(.daemonDown, backAt: nil, now: now) == nil)
  }

  @Test func aTimeIsAtMostAsFarAheadAsTheMacTakes() {
    let view = FakeSettings.leftAlone.restart
    let spans = [10, 30, 60, 120].map(TimeAway.minutes)
    #expect(TimeAway.all(view, named: nil, now: now) == spans)
    let near = now.millis + 45 * minute
    #expect(TimeAway.all(view, named: near, now: now) == [.until(near)] + spans)
    for wrong in [now.millis, now.millis - minute, now.millis + 121 * minute] {
      #expect(TimeAway.all(view, named: wrong, now: now) == spans)
    }
    #expect(TimeAway.until(near).backAt(now: now) == near)
    #expect(TimeAway.minutes(10).backAt(now: now) == now.millis + 10 * minute)
  }

  @Test func theSheetSaysWhatStopsAndThatNothingIsRestarted() {
    let body = restart(now.millis + 10 * minute)
    #expect(OwnerWords.title(body) == "Stop everything for a restart of your Mac")
    #expect(OwnerWords.act(body) == "Stop everything")
    let time = Words.moment(now.addingTimeInterval(600), now: now)
    #expect(
      OwnerWords.fields(body, now: now).map { [$0.name, $0.value] } == [["Back about", time]])
    #expect(
      OwnerWords.warning(body, now: now)?.contains("Xinu Bot restarts nothing itself") == true)
  }

  @Test func whatNobodyMeasuredIsNoFault() {
    let line = { (id: String, state: String) in
      HealthLine(HealthComponent(component: id, title: "Clock", state: state, detail: "Why."))
    }
    #expect(line("host.clock", "unknown").isOpen && !line("host.clock", "unknown").isFine)
    #expect(!line("host.clock", "degraded").isOpen && line("host.clock", "degraded").needsMac)
    // Xinu Host itself that does not answer stays one.
    #expect(!line("host", "unknown").isOpen)
  }

  @Test func aNoticeLeadsToThePageWithTheTimeThatWasNamed() {
    guard case .open("host", let none)? = NoticeModule.way(to: NoticePlace(place: .host)),
      case .open("host", let named)? = NoticeModule.way(
        to: NoticePlace(place: .hostRestart, values: ["expectedBackAt": .integer(17)]))
    else {
      Issue.record("no way")
      return
    }
    #expect(none.isEmpty && named == ["back": "17"])
  }

  @Test("restart.signed: the sheet stops everything, the app hears it, and a resume takes it back")
  func signedAndTakenBack() async throws {
    let (demo, workspace) = try await open()
    let back = workspace.now().millis + 10 * minute
    try await sign(restart(back), workspace)
    #expect(await demo.daemon.settings.host.restart.state == .ready)
    #expect(await demo.daemon.settings.host.restart.expectedBackAt == back)
    try await eventually("the app knows when") { workspace.news.macBackAt == back }
    try await eventually("it stands still") { workspace.link == .paused }
    let answer: HostAnswer = try await workspace.load("/host")
    #expect(answer.restart.state == .ready && !answer.restart.steps.isEmpty)

    // The owner's own word on a pause leaves the restart alone, and the sheet says so.
    #expect(try await sign(OwnerAsk.resume, workspace) == FakeDaemon.heldByRestart)
    #expect(await demo.daemon.settings.host.restart.state == .ready)
    #expect(try await sign(OwnerAsk.noRestart, workspace) == nil)
    try await eventually("nothing is on its way") { workspace.news.macBackAt == nil }
  }

  @Test func aRowThatTheOwnerLeavesIsNoFault() async throws {
    let (_, workspace) = try await open()
    _ = try await workspace.now(
      Mutation(kind: .other, route: "POST /host/readiness/os_updates/leave"))
    let answer: HostAnswer = try await workspace.load("/host")
    #expect(answer.next == nil)
    #expect(answer.rows.first { $0.id == "os_updates" }?.isChosen == true)
    #expect(HostPage.symbol(try #require(answer.rows.first { $0.id == "clock" })) == "questionmark")
  }

  @Test func whatIsNotKnownNeverLooksDone() {
    var answer = FakeSettings.leftAlone
    #expect(HostPage.look(answer) == .needs)
    answer.next = nil
    answer.rows[1].isChosen = true
    #expect(HostPage.look(answer) == .waiting, "the clock was not read")
    answer.rows[2].state = .right
    #expect(HostPage.look(answer) == .done)
    answer.rows = []
    #expect(HostPage.look(answer) == .waiting)
  }

  @Test func anEmptyBatteryIsSaidInPlainWords() {
    let (inside, box) = (HostLowPower(percent: 9), HostLowPower(percent: 9, source: .ups))
    #expect(
      LinkWords.emptied(.paused, by: inside)?.title == "The battery of your Mac is nearly empty")
    #expect(LinkWords.emptied(.paused, by: box)?.title == "The UPS of your Mac is nearly empty")
    for link in [LinkState.hostSilent(now), .daemonDown, .unreachable] {
      #expect(
        LinkWords.emptied(link, by: inside)?.title == "The battery of your Mac is probably empty")
      #expect(LinkWords.emptied(link, by: box)?.title == "The UPS of your Mac is probably empty")
      #expect(LinkWords.emptied(link, by: nil) == nil)
    }
    for link in [LinkState.live, .noInternet, .connecting] {
      #expect(LinkWords.emptied(link, by: inside) == nil)
      #expect(LinkWords.emptied(link, by: box) == nil)
    }
  }

  /// Gives what the sheet says after it was taken.
  @discardableResult
  private func sign(_ body: OwnerBody, _ workspace: Workspace) async throws -> String? {
    let sheet = SigningModel(SigningItem(request: .owner(body), card: nil), workspace: workspace) {}
    await sheet.load()
    sheet.end(of: sheet.reading, isVisible: true)
    await sheet.sign()
    #expect(sheet.problem == nil)
    return sheet.note
  }
}

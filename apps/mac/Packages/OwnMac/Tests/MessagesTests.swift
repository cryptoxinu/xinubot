import Foundation
import Testing

@testable import MacCore
@testable import OwnMac

@Suite("start.ready") struct MessagesTests {
  private func word(_ text: String) -> GuestWord? { GuestWord(line: Data(text.utf8)) }

  @Test func aHelloIsNoDesktopAndADesktopIsNotReady() {
    var progress = GuestProgress(attempt: 7)
    #expect(progress.stage == .started)
    progress.word = GuestWord(
      helper: HelperKit.version, os: "27.0", isSignedIn: false, hasDesktop: false, now: 1)
    #expect(progress.stage == .hello)
    progress.hasRelayAnswered = true
    #expect(progress.stage == .hello, "the relay alone is no desktop")
    progress.word?.isSignedIn = true
    #expect(progress.stage == .hello)
    progress.word?.hasDesktop = true
    #expect(progress.stage == .ready)
    progress.hasRelayAnswered = false
    #expect(progress.stage == .desktop)
    #expect(
      progress.report
        == .stage(
          attempt: 7, stage: .desktop, os: "27.0", helper: HelperKit.version, isResting: false,
          inside: nil))
  }

  @Test func afterARestItIsReadyOnlyWhenItHasSpokenAndTheNewRelayHasAnswered() {
    var progress = GuestProgress(attempt: 7)
    let word = GuestWord(
      helper: HelperKit.version, os: "27.0", isSignedIn: true, hasDesktop: true, now: 1)
    progress.word = word
    progress.hasRelayAnswered = true
    progress.rested()
    #expect(progress.isResting && progress.stage == .ready)
    progress.woke()
    #expect(!progress.isResting && progress.stage == .started)
    progress.word = word
    #expect(progress.stage == .desktop, "the relay from before the rest is closed")
    progress.hasRelayAnswered = true
    #expect(progress.stage == .ready)
  }

  /// An older helper is told to take the one of this build. Until it has, nobody works with it.
  @Test func anotherHelperThanTheOneOnTheDiskIsNeverReady() {
    var progress = GuestProgress(attempt: 7, kit: "2")
    #expect(!progress.hasRightHelper, "nobody has spoken")
    progress.hasRelayAnswered = true
    for (helper, stage) in [("1", Stage.hello), ("2", .ready), ("3", .hello)] {
      progress.word = GuestWord(
        helper: helper, os: "27.0", isSignedIn: true, hasDesktop: true, now: 1)
      #expect(progress.stage == stage && progress.hasRightHelper == (helper == "2"))
    }
    progress.forget()
    #expect(progress.stage == .started && !progress.hasRelayAnswered)
  }

  @Test func howItIsInsideIsReadWithItsLimits() {
    let inside = #"{"level":"warn","swap":5,"disk_free":7}"#
    func line(_ inside: String) -> String {
      #"{"helper":"1","os":"27.0","signed_in":true,"desktop":true,"now":1,"inside":\#(inside)}"#
    }
    #expect(word(line(inside))?.inside == Inside(level: .warn, swap: 5, diskFree: 7))
    for bad in [
      inside.replacing("warn", with: "fine"), inside.replacing("5", with: "-1"),
      inside.replacing("7", with: "9000000000000000000"), inside.replacing("7", with: "\"7\""),
    ] { #expect(word(line(bad)) == nil, "\(bad)") }
  }

  @Test func aLineOfTheGuestIsReadAsSixThingsOrNotAtAll() {
    let good =
      #"{"helper":"1.2","os":"27.0.1","signed_in":true,"desktop":false,"now":7,"more":"x"}"#
    #expect(
      word(good)
        == GuestWord(helper: "1.2", os: "27.0.1", isSignedIn: true, hasDesktop: false, now: 7))
    #expect(word(good.replacing(":7,", with: ":9007199254740992,")) != nil)
    #expect(word(good.replacing(":7,", with: ":0,")) != nil)
    for bad in [
      // The ends of the numbers: a sum with one of them would end `xinu-vm`, and the guest with it.
      good.replacing(":7,", with: ":-9223372036854775808,"),
      good.replacing(":7,", with: ":9223372036854775807,"),
      good.replacing(":7,", with: ":9007199254740993,"), good.replacing(":7,", with: ":-1,"),
      "", "{}", good.replacing("27.0.1", with: "27; say hello"), good.replacing("1.2", with: ""),
      good.replacing("true", with: "1"), good.replacing("1.2", with: "1.2.3.4"),
      good.replacing("\"x\"", with: "\"" + String(repeating: "x", count: 1024) + "\""),
    ] { #expect(word(bad) == nil, "\(bad.prefix(80))") }
  }

  @Test func anOrderAndAReportComeBackAsTheyWere() throws {
    let start = Order.start(
      attempt: 3, folder: "/x/mac", size: GuestSize(memoryMb: 4096, cpus: 2),
      way: "/x/run/web.sock", proxy: ProxyCredential(username: "u", password: "p"),
      kit: "/x/kit.cdr")
    let orders: [Order] = [
      start, .stop(attempt: 3), .pause(attempt: 3), .rest(attempt: 3),
      .wake(attempt: 3, proxy: nil),
      .wake(attempt: 3, proxy: ProxyCredential(username: "u", password: "p")), .look,
      .make(
        attempt: 3, folder: "/x/mac", size: GuestSize(memoryMb: 4096, cpus: 2), kit: "/x/kit.cdr",
        login: .new()),
    ]
    for order in orders {
      #expect(try JSONDecoder().decode(Order.self, from: JSONEncoder().encode(order)) == order)
    }
    let reports: [Report] = [
      .refused(attempt: 3, shares: [.folder], words: "a folder is shared"),
      .stage(
        attempt: 3, stage: .ready, os: "27.0", helper: HelperKit.version, isResting: true,
        inside: Inside(level: .normal, swap: 0, diskFree: 1)),
      .image(os: "27.0.0"), .image(os: nil), .making(attempt: 3, step: .setUp, percent: nil),
      .made(attempt: 3, os: "27.0.0"), .notMade(attempt: 3, fault: .shutDown),
    ]
    for report in reports {
      #expect(try JSONDecoder().decode(Report.self, from: JSONEncoder().encode(report)) == report)
    }
  }
}

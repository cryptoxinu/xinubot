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

  @Test func theValueForThePortOfTheViewIsOneOrTheLineIsNone() {
    let value = DeskValue.new()
    #expect(DeskValue.isOne(value) && value != DeskValue.new())
    func line(_ value: String) -> String {
      #"{"helper":"1","os":"27.0","signed_in":true,"desktop":true,"now":1,"desk":\#(value)}"#
    }
    #expect(word(line("\"\(value)\""))?.desk == value)
    for bad in [
      "\"\"", "7", "\"\(value.dropLast())\"", "\"\(value)0\"", "\"\(value.dropLast())G\"",
    ] {
      #expect(word(line(bad)) == nil, "\(bad)")
    }
  }

  @Test func aLineOfTheGuestIsReadAsSevenThingsOrNotAtAll() {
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

  /// Whatever owns the guest can write these, so another answer, or one without a measure, is none.
  @Test func anAnswerFromInsideIsHeldToWhatWasAsked() {
    let long = String(repeating: "x", count: 1001)
    let good: [(InsideAsk, InsideSays)] = [
      (.front, .front(app: "Notes", isSecret: nil)), (.front, .refused(.unsupported)),
      (.note, .apps(before: [], after: ["Notes"])), (.next, .piece(Data(), isLast: true)),
      (.next, .piece(Data(count: InsideSays.largestPiece), isLast: false)),
      (.files, .files([InsideFile(name: "a", kind: .link, bytes: 0)])),
      (.piece(Data(), isLast: true), .done),
    ]
    for (ask, says) in good { #expect(says.isAnswer(to: ask), "\(ask)") }
    let bad: [(InsideAsk, InsideSays)] = [
      (.front, .done), (.next, .done), (.files, .piece(Data(), isLast: true)),
      (.front, .front(app: long, isSecret: false)), (.note, .apps(before: [long], after: [])),
      (.note, .apps(before: [], after: Array(repeating: "x", count: 101))),
      (.next, .piece(Data(), isLast: false)),
      (.next, .piece(Data(count: InsideSays.largestPiece + 1), isLast: false)),
      (.files, .files([InsideFile(name: "a", kind: .file, bytes: -1)])),
      (.files, .files(Array(repeating: InsideFile(name: "a", kind: .file, bytes: 1), count: 1001))),
    ]
    for (ask, says) in bad { #expect(!says.isAnswer(to: ask), "\(ask)") }
  }

  @Test func onlyAViewAndTheMakingNeedAWindow() {
    let look = ScreenLook(number: 1, maxEdge: 1, fps: 1, kbps: 1)
    #expect(Order.desk(attempt: 1, number: 1, ask: .show(look)).needsWindow)
    #expect(Order.desk(attempt: 1, number: 1, ask: .touch(.text("a"))).needsWindow)
    for order in [Order.rest(attempt: 1), .look, .desk(attempt: 1, number: 1, ask: .releaseAll)] {
      #expect(!order.needsWindow)
    }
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
        attempt: 3, folder: "/x/mac", size: GuestSize(memoryMb: 4096, cpus: 2),
        diskBytes: 53_687_091_200, kit: "/x/kit.cdr", login: .new()),
      .desk(
        attempt: 3, number: 1,
        ask: .show(ScreenLook(number: 2, maxEdge: 1280, fps: 7.5, kbps: 900))),
      .desk(attempt: 3, number: 2, ask: .touch(.pointer(phase: .up, x: 1, y: 2.5, button: .right))),
      .desk(attempt: 3, number: 3, ask: .touch(.key(code: "KeyA", isDown: true))),
      .desk(attempt: 3, number: 4, ask: .freeze(gen: 7, isFrozen: true)),
      .desk(attempt: 3, number: 5, ask: .file(number: 9, ask: .piece(Data([1, 2]), isLast: true))),
      .shown(attempt: 3, look: 2),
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
      .answered(attempt: 3, number: 1, answer: .done),
      .answered(attempt: 3, number: 2, answer: .refused(.notFound)),
      .answered(attempt: 3, number: 3, answer: .says(.left(isSecret: nil, hasOwnerApps: true))),
      .picture(attempt: 3, picture: ScreenPicture(look: 2, data: Data([255]), app: "Notes", x: 1)),
    ]
    for report in reports {
      #expect(try JSONDecoder().decode(Report.self, from: JSONEncoder().encode(report)) == report)
    }
  }
}

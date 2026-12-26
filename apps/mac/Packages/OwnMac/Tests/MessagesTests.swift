import Foundation
import Testing

@testable import OwnMac

@Suite("start.ready") struct MessagesTests {
  private func word(_ text: String) -> GuestWord? { GuestWord(line: Data(text.utf8)) }

  @Test func aHelloIsNoDesktopAndADesktopIsNotReady() {
    var progress = Progress(attempt: 7)
    #expect(progress.stage == .started)
    progress.word = GuestWord(helper: "1", os: "27.0", isSignedIn: false, hasDesktop: false)
    #expect(progress.stage == .hello)
    progress.hasRelayAnswered = true
    #expect(progress.stage == .hello, "the relay alone is no desktop")
    progress.word?.isSignedIn = true
    #expect(progress.stage == .hello)
    progress.word?.hasDesktop = true
    #expect(progress.stage == .ready)
    progress.hasRelayAnswered = false
    #expect(progress.stage == .desktop)
    #expect(progress.report == .stage(attempt: 7, stage: .desktop, os: "27.0", helper: "1"))
  }

  @Test func aLineOfTheGuestIsReadAsFourThingsOrNotAtAll() {
    let good = #"{"helper":"1.2","os":"27.0.1","signed_in":true,"desktop":false,"more":"x"}"#
    #expect(
      word(good) == GuestWord(helper: "1.2", os: "27.0.1", isSignedIn: true, hasDesktop: false))
    for bad in [
      "", "{}", good.replacing("27.0.1", with: "27; say hello"), good.replacing("1.2", with: ""),
      good.replacing("true", with: "1"), good.replacing("1.2", with: "1.2.3.4"),
      good.replacing("\"x\"", with: "\"" + String(repeating: "x", count: 1024) + "\""),
    ] { #expect(word(bad) == nil, "\(bad.prefix(80))") }
  }

  @Test func anOrderAndAReportComeBackAsTheyWere() throws {
    let start = Order.start(
      attempt: 3, folder: "/x/mac", size: GuestSize(memoryMb: 4096, cpus: 2),
      way: "/x/run/web.sock", proxy: ProxyCredential(username: "u", password: "p"))
    for order in [start, .stop(attempt: 3), .pause(attempt: 3)] {
      #expect(try JSONDecoder().decode(Order.self, from: JSONEncoder().encode(order)) == order)
    }
    let report = Report.refused(attempt: 3, shares: [.folder], words: "a folder is shared")
    #expect(try JSONDecoder().decode(Report.self, from: JSONEncoder().encode(report)) == report)
  }
}

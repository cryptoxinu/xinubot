import Foundation
import Testing
import XinuPlatform

@Suite struct BuildPaperTests {
  private func paper(_ inside: String) -> Data {
    Data([0x30, 0x82, 0xff, 0x00])
      + Data(
        """
        <?xml version="1.0" encoding="UTF-8"?>
        <plist version="1.0"><dict>\(inside)</dict></plist>
        """.utf8) + Data([0xa0, 0x82, 0x00])
  }

  @Test func readsTheEndAndThePushServiceOutOfTheEnvelope() throws {
    let found = try #require(
      BuildPaper(
        paper(
          """
          <key>ExpirationDate</key><date>2027-03-01T10:00:00Z</date>
          <key>Entitlements</key><dict><key>aps-environment</key><string>development</string></dict>
          """)))
    #expect(found.ends == (try Date("2027-03-01T10:00:00Z", strategy: .iso8601)))
    #expect(found.pushEnvironment == "development")
  }

  @Test func whatIsNoPaperSaysNothing() {
    #expect(BuildPaper(Data("no paper".utf8)) == nil)
    #expect(BuildPaper(paper("<key>Name</key><string>One</string>")) == nil)
  }
}

@Suite struct NoticeReplyTests {
  /// The system ends the app as soon as the answer to a notice is said to be done.
  @Test func anAnswerLastsUntilItIsCarriedOut() async {
    let replies = NoticeReplies()
    let reply = NoticeReply(notice: "crd_1", category: "approval", action: "deny")
    let carrying = Task { await replies.carry(reply, atMost: .seconds(60)) }
    for await heard in replies.stream() {
      #expect(heard == reply)
      break
    }
    replies.finish(reply)
    await carrying.value
  }

  @Test func nobodyWaitsForeverForOne() async {
    let replies = NoticeReplies()
    await replies.carry(
      NoticeReply(notice: "crd_1", category: "approval", action: "deny"), atMost: .milliseconds(10))
  }
}

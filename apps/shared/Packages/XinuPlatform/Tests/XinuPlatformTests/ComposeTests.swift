import Foundation
import Testing

@testable import XinuPlatform

/// Where Messages can only be opened, it is opened with the right chat, and no word of the text is in the address.
@Suite struct ComposeTests {
  private func chat(_ participants: String...) -> String? {
    ComposeRequest(participants: participants, text: "Hello").chat?.absoluteString
  }

  @Test func oneReaderHasAChat() {
    #expect(chat("+12125550112") == "sms:+12125550112")
    #expect(chat("mira@holt.example") == "sms:mira@holt.example")
    #expect(chat("+1 212&body=x") == "sms:+1%20212%26body%3Dx")
    #expect(chat("") == nil)
  }

  @Test func aGroupHasNone() {
    #expect(chat("+12125550112", "+12125550113") == nil)
    #expect(chat() == nil)
  }
}

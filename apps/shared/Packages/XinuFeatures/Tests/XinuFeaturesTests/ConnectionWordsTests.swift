import Testing
import XinuProtocol
import XinuSync

@testable import XinuFeatures

/// Rules 17, 18 and 22 of the link, in words.
@Suite("link.page") struct ConnectionWordsTests {
  private func words(_ way: LinkWay?, isLive: Bool = true) -> ConnectionWords {
    ConnectionWords(way: way, isLive: isLive, choice: .auto)
  }

  @Test func theWayInUseIsNamedAsTheConnectionSaysIt() {
    #expect(words(.direct).title == "Direct")
    #expect(words(.own).title == "Through our relay")
    #expect(words(.free).title == "Through iroh's free relay")
    #expect(words(.free, isLive: false).title == "Not connected")
    #expect(words(nil).title == "Connected")
    #expect(words(.direct).card == "Direct. Automatic")
  }

  @Test func aRelayThatDoesNotAnswerChangesNothingAndTheAppSaysSo() {
    #expect(
      words(.free).words(for: Connection.Failure.noAnswer(.own))
        == "Our relay does not answer. You are still connected through iroh's free relay.")
    #expect(
      words(.direct).words(for: Connection.Failure.noAnswer(.free))
        == "iroh's free relay does not answer. You are still connected directly.")
    #expect(
      words(.own, isLive: false).words(for: Connection.Failure.noAnswer(.free))
        == "iroh's free relay does not answer. Nothing was changed.")
    #expect(
      words(.free).words(for: Connection.Failure.refused("there is no relay of your own"))
        == "There is no relay of your own.")
  }

  @Test func anAddressIsHttpsAndANameWithNothingBehindIt() {
    for good in [
      "relay.example", " https://relay.example ", "https://relay.example/", "HTTPS://Relay.Example",
    ] {
      #expect(ConnectionWords.address(good) == "https://relay.example/", "\(good)")
    }
    #expect(ConnectionWords.address("relay.example:8443") == "https://relay.example:8443/")
    for bad in [
      "", "relay", "http://relay.example", "https://a@relay.example", "https://relay.example/x",
      "https://relay.example/?a", "https://relay.example#a", "relay .example", ".example",
      "wss://relay.example",
    ] {
      #expect(ConnectionWords.address(bad) == nil, "\(bad)")
    }
  }

  @Test func theDayOfTheBillMayBeLeftOut() {
    #expect(ConnectionWords.day(" ") == .some(nil))
    #expect(ConnectionWords.day("12") == .some(12))
    for bad in ["0", "32", "x", "-1"] { #expect(ConnectionWords.day(bad) == nil, "\(bad)") }
  }
}

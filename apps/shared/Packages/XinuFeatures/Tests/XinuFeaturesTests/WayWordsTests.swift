import Testing
import XinuProtocol
import XinuSync

@testable import XinuFeatures

/// Rules 17, 18 and 22 of the link, in words.
@Suite("link.page") struct WayWordsTests {
  private func words(_ way: LinkWay?, isLive: Bool = true) -> WayWords {
    WayWords(way: way, isLive: isLive, choice: .auto)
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

  @Test("link.only: whoever chose one relay alone is told that it is this one that is silent")
  func oneRelayAlone() {
    #expect(LinkWords(.unreachable)?.title == "Your Mac cannot be reached from here")
    #expect(LinkWords(.unreachable, only: .own)?.title == "Our relay does not answer")
    #expect(LinkWords(.unreachable, only: .free)?.title == "iroh's free relay does not answer")
    #expect(
      LinkWords(.unreachable, only: .own)?.words
        == "You chose it alone, so nothing else takes over. With Automatic the free relay does, until ours is back."
    )
    // Any other trouble has nothing to do with the choice.
    #expect(LinkWords(.noInternet, only: .own)?.title == LinkWords(.noInternet)?.title)
    #expect(LinkWords(.live, only: .own) == nil)
  }

  @Test func aRelayIsTriedFromHereOnlyOnceTheMacIsThere() {
    #expect(WayWords.trial(isOn: false, leads: nil).title == "Waiting for your Mac")
    #expect(!WayWords.trial(isOn: false, leads: nil).device.contains("Trying"))
    #expect(WayWords.trial(isOn: true, leads: nil).device == "Trying it")
    #expect(WayWords.trial(isOn: true, leads: true).title == "Both ends have used it")
    #expect(WayWords.trial(isOn: true, leads: false).device == "It does not get through")
  }

  @Test func anAddressIsHttpsAndANameWithNothingBehindIt() {
    for good in [
      "relay.example", " https://relay.example ", "https://relay.example/", "HTTPS://Relay.Example",
    ] {
      #expect(WayWords.address(good) == "https://relay.example/", "\(good)")
    }
    #expect(WayWords.address("relay.example:8443") == "https://relay.example:8443/")
    for bad in [
      "", "relay", "http://relay.example", "https://a@relay.example", "https://relay.example/x",
      "https://relay.example/?a", "https://relay.example#a", "relay .example", ".example",
      "wss://relay.example",
    ] {
      #expect(WayWords.address(bad) == nil, "\(bad)")
    }
  }

  @Test func theDayOfTheBillMayBeLeftOut() {
    #expect(WayWords.day(" ") == .some(nil))
    #expect(WayWords.day("12") == .some(12))
    for bad in ["0", "32", "x", "-1"] { #expect(WayWords.day(bad) == nil, "\(bad)") }
  }
}

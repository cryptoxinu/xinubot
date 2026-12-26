import Foundation
import Testing
import XinuDemo
import XinuProtocol
import XinuStore
import XinuSync

@testable import XinuCards
@testable import XinuFeatures

/// What an open talk says and does when the Mac is paused, slow or away.
@MainActor @Suite struct OpenTalkTests {
  /// A pause is no trouble with the link, so the pages about the Mac stay as they are. An open talk has nothing else
  /// that says it.
  @Test func anOpenTalkSaysThatEverythingIsPaused() {
    #expect(LinkWords.banner(.paused)?.title == "Xinu Bot is paused")
    #expect(LinkWords(.paused) == nil)
    #expect(LinkWords.banner(.live) == nil)
    #expect(LinkWords.banner(.noInternet) != nil && LinkWords(.noInternet) != nil)
  }
}

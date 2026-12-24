import Testing

@testable import XinuMac

@Test @MainActor func appHasItsName() {
  #expect(XinuMacApp.title == "Xinu Bot")
}

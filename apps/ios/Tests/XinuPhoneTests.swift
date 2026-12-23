import Testing

@testable import XinuPhone

@Test @MainActor func appHasItsName() {
  #expect(XinuPhoneApp.title == "Xinu Bot")
}

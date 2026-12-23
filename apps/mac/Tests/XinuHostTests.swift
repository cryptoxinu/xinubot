import Testing

@testable import XinuHost

@Test @MainActor func appHasItsName() {
  #expect(XinuHostApp.title == "Xinu Host")
}

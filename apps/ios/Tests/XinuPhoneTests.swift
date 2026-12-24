import Testing
import XinuPlatform

@testable import XinuPhone

@Test @MainActor func appHasItsName() {
  #expect(XinuPhoneApp.title == "Xinu Bot")
}

/// The system would take it and stay silent.
@Test func aNoticeForAPlaceNeedsThePlace() async {
  await #expect(throws: NoticeError.placeNotAllowed) {
    try await PhoneNotifier().schedule(
      Notice(id: "one", title: "", body: ""),
      .region(latitude: 0, longitude: 0, radius: 100, entering: true))
  }
}

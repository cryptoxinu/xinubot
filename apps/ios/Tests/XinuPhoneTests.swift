import Testing
import UIKit
import XinuPlatform
import XinuSecurity

@testable import XinuPhone

@Test @MainActor func appHasItsName() {
  #expect(XinuPhoneApp.title == "Xinu Bot")
}

/// Apple refuses an upload without one. The build writes these names only when it found the pictures.
@Test func theBuiltAppHoldsItsIcon() throws {
  let icons = try #require(Bundle.main.infoDictionary?["CFBundleIcons"] as? [String: Any])
  let primary = try #require(icons["CFBundlePrimaryIcon"] as? [String: Any])
  #expect(primary["CFBundleIconName"] as? String == "AppIcon")
  let files = try #require(primary["CFBundleIconFiles"] as? [String])
  #expect(!files.isEmpty)
  for file in files { #expect(UIImage(named: file) != nil, "\(file)") }
}

/// Without this line the system sets no alarm at all, and says so to nobody.
@Test func theBuiltAppSaysWhyItSetsAlarms() throws {
  let line = Bundle.main.object(forInfoDictionaryKey: "NSAlarmKitUsageDescription") as? String
  #expect(try !#require(line).isEmpty)
}

/// The system would take it and stay silent.
@Test func aNoticeForAPlaceNeedsThePlace() async {
  await #expect(throws: NoticeError.placeNotAllowed) {
    try await PhoneNotifier(
      reader: PushReader(identities: MemoryIdentityStore(), keys: SoftwareVault())
    ).schedule(
      Notice(id: "one", title: "", body: ""),
      .region(latitude: 0, longitude: 0, radius: 100, entering: true))
  }
}

/// The cover goes away with "active". If that overtook the "inactive" before it, the app would stay covered.
@Test @MainActor func whatTheSystemSaysKeepsItsOrder() async {
  let session = PhoneSession()
  let rounds = 200
  for _ in 0..<rounds {
    NotificationCenter.default.post(name: UIApplication.willResignActiveNotification, object: nil)
    NotificationCenter.default.post(name: UIApplication.didBecomeActiveNotification, object: nil)
  }
  var heard: [SessionEvent] = []
  for await event in session.events {
    heard.append(event)
    if heard.count == 2 * rounds { break }
  }
  #expect(heard == (0..<rounds).flatMap { _ in [SessionEvent.inactive, .active] })
}

import Foundation
import Testing

@testable import XinuMac

@Suite struct FirstLookTests {
  /// The tests run inside the app, so it began before them and after the Mac was started.
  @Test func theAppKnowsWhenItBegan() throws {
    let began = try #require(FirstLook.began())
    let age = Date().timeIntervalSince(began)
    #expect(age > 0 && age < ProcessInfo.processInfo.systemUptime + 60)
    #expect(FirstLook.began() == began)
  }
}

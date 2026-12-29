import Look
import SwiftUI
import Testing
import XinuDemo
import XinuPlatform
import XinuProtocol
import XinuSync

@testable import XinuCards
@testable import XinuFeatures

/// The section for Apple Health: off at first, and what it says of iOS and of the cloud (R-642).
@MainActor @Suite("health.page") struct HealthDaysPageTests {
  @Test func itIsOffUntilTheOwnerSignsAndThenSaysWhatTheMacHas() async throws {
    let demo = try await Demo()
    await demo.client.start()
    guard case .open(let workspace) = demo.client.phase else {
      Issue.record("not open")
      return
    }
    let health = workspace.healthDays
    await health.show()
    try await until { health.state != nil }
    #expect(!health.isOn && health.canRead)
    let body = health.body(of: HealthKind.known, older: false)
    #expect(body.kinds.count == 4)
    try await workspace.submit(.healthKinds(body), reason: "Read them")
    try await until { health.isOn }
    // The system has not asked the owner yet, so nothing was read.
    #expect(await demo.daemon.health?.reports.isEmpty == true)
    try await health.askSystem()
    try await until { health.shown?.said.contains { $0.text.hasPrefix("Steps: ") } == true }
    health.hide()
    #expect(health.shown == nil)
  }

  @Test func itPromisesNothingThatIOSDoesNotTell() {
    #expect(HealthDaysWords.silence.contains("does not tell"))
    #expect(HealthDaysWords.promise.contains("No model in a cloud"))
    #expect(HealthDaysWords.stays.contains("stay on your Mac until you delete them"))
    #expect(HealthDaysWords.day("2027-01-19").contains("19"))
    #expect(HealthDaysWords.day("no day") == "no day")
  }

  private func until(_ holds: () -> Bool) async throws {
    for _ in 0..<1000 where !holds() { try await Task.sleep(for: .milliseconds(5)) }
    #expect(holds())
  }
}

import Foundation
import Testing

@testable import XinuPhone
@testable import XinuShared

/// The code of a new device on its way from the pages of the system to the app (L92f, rules 82 to 84).
@MainActor @Suite struct PairingTests {
  private let root = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString)
  private var drop: PairingDrop { SharedFolder(root: root).pairing }

  private func clean() { try? FileManager.default.removeItem(at: root) }
  private func left() -> [String] {
    (FileManager.default.enumerator(atPath: root.path(percentEncoded: false))?.allObjects ?? [])
      .compactMap { $0 as? String }
  }

  @Test func theAppAddsWhatTheSystemHandsOverAndNothingOfItStays() async throws {
    defer { clean() }
    var added: [String] = []
    let pairing = PhonePairing(drop: drop, show: { [drop] in try await drop.hand("MT:CODE") })
    try await pairing.take { code in
      added.append(code)
      // It is off the disk before anything is done with it.
      #expect(left().filter { $0.hasSuffix("code") }.isEmpty)
      return true
    }
    #expect(added == ["MT:CODE"])
    #expect(left().isEmpty)
  }

  @Test func thePageOfTheSystemHearsThatTheServerDidNotTakeIt() async throws {
    defer { clean() }
    let pairing = PhonePairing(drop: drop, show: { [drop] in try await drop.hand("MT:CODE") })
    await #expect(throws: PairingDrop.Failure.notAdded) { try await pairing.take { _ in false } }
    #expect(left().isEmpty)
  }

  @Test func aCodeForWhichNobodyWaitsIsWrittenNowhere() async throws {
    defer { clean() }
    await #expect(throws: PairingDrop.Failure.nobodyWaits) { try await drop.hand("MT:CODE") }
    #expect(left().isEmpty)
    // Nobody looks any more: it is taken away again.
    try drop.open()
    await #expect(throws: PairingDrop.Failure.noWord) {
      try await drop.hand("MT:CODE", patience: .milliseconds(500))
    }
    #expect(try drop.take() == nil)
  }

  @Test func noBuildOffersItBeforeTheTrialOnARealPhone() {
    #expect(PhonePairing.ofThisBuild == nil)
  }
}

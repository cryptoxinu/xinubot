import Foundation
import Look
import SwiftUI
import Testing
import XinuCompat
import XinuProtocol

@testable import XinuFeatures

/// L52: a login comes from the app Passwords into the vault, one at a time by the system's picker or several at once.
@MainActor @Suite struct BringOverTests {
  private func list(_ leftOut: Int = 0) -> BroughtList {
    BroughtList(
      PasswordsTransfer.Brought(
        logins: [
          BroughtLogin(
            id: 0, title: "Shop", site: URL(string: "https://shop.example/login"), user: "robin",
            password: "canary-1", seed: "otpauth://totp/code?secret=GEZDGNBV"),
          BroughtLogin(
            id: 1, title: "", site: URL(string: "https://club.example"), user: "",
            password: "canary-2"),
          BroughtLogin(id: 2, title: "Router", site: nil, user: "admin", password: "canary-3"),
        ], leftOut: leftOut))
  }

  @Test func itIsOffUntilItsTrial() { #expect(!BringOver.isOn) }

  /// The picker of the system belongs over the name and the password of a login, and over nothing else.
  @Test func thePickerIsOverALogin() {
    #expect(VaultWords.loginEntry("user") == .username)
    #expect(VaultWords.loginEntry("password") == .password)
    #expect(VaultWords.loginEntry("seed") == nil)
  }

  @Test func onlyWhatIsTickedGoesAndNothingStays() async {
    let list = list()
    #expect(list.ticked == [0, 1, 2])
    list.ticked.remove(1)
    var given: [VaultGivenItem] = []
    await list.save(space: "work") { given.append($0) }
    #expect(given.map(\.title) == ["Shop", "Router"])
    #expect(given.map(\.site) == ["https://shop.example", nil])
    #expect(given[0].fields.map(\.name) == ["user", "password", "seed"])
    #expect(given.allSatisfy { $0.kind == .login && $0.space == "work" })
    #expect(list.logins.isEmpty && list.saved == 2)
  }

  @Test func afterAFailureTheRestIsStillThere() async {
    struct Broken: Error {}
    let list = list()
    var tries = 0
    await list.save(space: "work") { _ in
      tries += 1
      if tries == 2 { throw Broken() }
    }
    #expect(tries == 2 && list.saved == 1 && list.problem != nil)
    #expect(list.logins.map(\.id) == [1, 2])
    await list.save(space: "work") { _ in }
    #expect(list.saved == 3 && list.problem == nil && list.logins.isEmpty)
  }

  nonisolated private static let sizes: [DynamicTypeSize] =
    Size.target == Size.touch ? [.large, .accessibility5] : [.large]

  @Test(arguments: Self.sizes) func pictures(size: DynamicTypeSize) async {
    func expectAlike(_ name: String, _ list: BroughtList) {
      let view = VStack(alignment: .leading, spacing: 0) {
        BringOverView(list: list, space: .constant("personal"))
        BringOverFoot(list: list, save: {}, close: {})
      }
      .padding(Space.page)
      let problems = LookPicture.check(
        view, "vault-bring-\(name)-\(size == .large ? "usual" : "largest")", size: size)
      #expect(problems.isEmpty, "\(problems.joined(separator: "\n"))")
    }
    expectAlike("ask", list(2))
    let done = list()
    await done.save(space: "personal") { _ in }
    expectAlike("kept", done)
  }
}

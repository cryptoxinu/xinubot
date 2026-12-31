import Look
import SwiftUI
import Testing
import XinuProtocol

@testable import XinuFeatures

/// L84b in the app: what somebody else sent is kept by the Mac, and the sheet names only who sent it.
@MainActor @Suite struct SentTests {
  @Test func nothingLeadsThereYet() {
    #expect(!VaultSent.isOn)
    let notice = NoticeCard(
      code: "sent_secret", text: "A mail has a password in it.", actions: [.open, .ack],
      opens: NoticePlace(
        place: .vaultSent, values: ["account": .string("acc_1"), "message": .string("m-1")]))
    #expect(!NoticeModule.opensPage(notice))
  }

  /// A bot that works for only one device keeps its things there: this one says where they are and shows no name.
  @Test func whatAnotherDeviceShowsHasNoNameHere() {
    #expect(KeptNow(VaultAddAnswer(version: 1)) == .away(isUnseen: false))
    #expect(KeptNow(VaultAddAnswer(unseen: true, version: 1)) == .away(isUnseen: true))
  }

  nonisolated private static let sizes: [DynamicTypeSize] =
    Size.target == Size.touch ? [.large, .accessibility5] : [.large]

  private func expectAlike(_ name: String, _ size: DynamicTypeSize, _ sheet: SentView) {
    let view = VStack(alignment: .leading, spacing: 0) {
      sheet
      SentFoot(isKept: sheet.kept != nil, save: {}, close: {})
    }
    .padding(Space.page)
    let problems = LookPicture.check(
      view, "vault-sent-\(name)-\(size == .large ? "usual" : "largest")", size: size)
    #expect(problems.isEmpty, "\(problems.joined(separator: "\n"))")
  }

  @Test(arguments: Self.sizes) func pictures(size: DynamicTypeSize) {
    let from = "dana.reed@accounting.firm.example"
    expectAlike("ask", size, SentView(from: from))
    let chip = VaultChip(
      item: "itm_1", kind: .login, title: "Sign-in from \(from)", hint: VaultHint())
    expectAlike("kept", size, SentView(from: from, kept: .here(chip)))
  }
}

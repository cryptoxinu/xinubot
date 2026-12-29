import Foundation
import Testing
import XinuProtocol

@testable import XinuCards
@testable import XinuFeatures

/// `code.offer`, `code.stop` (L18b): where the owner lets the codes of a site be read, and where they end it.
@MainActor @Suite struct CodeSourceTests {
  private let samples = Samples()
  private let catalog = Catalog(registrations)
  private let codes = NoticeCodes(
    account: "acc_shop", site: "shop.example", source: "acc_mail",
    sourceName: "Google, sam@example.com", sender: "codes@shop.example")

  private func offer(_ codes: NoticeCodes?) -> CardRecord {
    samples.card(
      .notice(
        NoticeCard(
          code: "code_source", text: "The code for shop.example came from codes@shop.example.",
          actions: [.readCodes, .ack], codes: codes)))
  }

  @Test func theButtonSignsExactlyWhatWasFound() throws {
    let actions = catalog.actions(offer(codes), CardStatus())
    #expect(actions.map(\.id) == ["read_codes", "ack"])
    #expect(
      actions.map { String(localized: $0.title) } == ["Read codes for shop.example", "Not now"])
    #expect(actions.map(\.style) == [.main, .plain])
    guard case .sign(.owner(.codeSource(let signed)))? = actions.first?.effect else {
      Issue.record("it does not sign")
      return
    }
    #expect(signed.account == "acc_shop" && signed.source == "acc_mail")
    #expect(signed.sender == "codes@shop.example")
    // Without what would be signed there is nothing to agree to.
    #expect(catalog.actions(offer(nil), CardStatus()).map(\.id) == ["ack"])
  }

  @Test func theSheetSaysWhoseCodesAndWhen() {
    let body = OwnerBody.codeSource(
      OwnerCodeSource(
        expiresAt: 0, epoch: 0, deviceId: "", nonce: "", account: "acc_shop", source: "acc_mail",
        sender: "codes@shop.example"))
    #expect(
      OwnerWords.title(body, of: "shop.example") == "Read sign-in codes for shop.example")
    #expect(OwnerWords.title(body) == "Read the sign-in codes of one site")
    #expect(OwnerWords.act(body) == "Read these codes")
    #expect(
      OwnerWords.fields(body).map(\.value) == [
        "codes@shop.example", CodeWords.when, CodeWords.what,
      ])
  }
}

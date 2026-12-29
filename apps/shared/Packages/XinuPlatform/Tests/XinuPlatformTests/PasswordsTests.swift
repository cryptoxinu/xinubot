import AuthenticationServices
import Foundation
import Testing

@testable import XinuCompat

/// L52b: what the app Passwords hands over becomes logins, and nothing else of it is read.
@Suite struct PasswordsTests {
  private func field(_ value: String) -> ASImportableEditableField {
    ASImportableEditableField(id: nil, fieldType: .string, value: value)
  }
  private func item(_ title: String, _ site: String?, _ credentials: [ASImportableCredential])
    -> ASImportableItem
  {
    ASImportableItem(
      id: Data(title.utf8), title: title,
      scope: site.flatMap { URL(string: $0) }.map { ASImportableCredentialScope(urls: [$0]) },
      credentials: credentials)
  }

  /// `transfer.yml` of both apps names it so. With another name the system would not open the app.
  @Test func theActivityIsTheOneThatTheAppDeclares() {
    #expect(PasswordsTransfer.activity == "ASCredentialExchangeActivityType")
  }

  @Test func onlyLoginsWithAPasswordAreTaken() {
    let login = ASImportableCredential.basicAuthentication(
      .init(userName: field("robin"), password: field("canary-1")))
    let code = ASImportableCredential.totp(
      .init(
        secret: Data("12345678901234567890".utf8), period: 30, digits: 6, userName: nil,
        algorithm: .sha1))
    let account = ASImportableAccount(
      id: Data([1]), userName: "", email: "", collections: [],
      items: [
        item("Shop", "https://shop.example/login", [login, code]),
        item("Only a code", nil, [code]),
        item("Club", nil, [login]),
      ])
    let brought = PasswordsTransfer.sorted(
      ASExportedCredentialData(
        accounts: [account], formatVersion: .v1, exporterRelyingPartyIdentifier: "",
        exporterDisplayName: "", timestamp: Date(timeIntervalSince1970: 0)))
    #expect(brought.leftOut == 1)
    #expect(brought.logins.map(\.title) == ["Shop", "Club"])
    #expect(brought.logins[0].user == "robin" && brought.logins[0].password == "canary-1")
    #expect(brought.logins[0].site?.host() == "shop.example" && brought.logins[1].site == nil)
    #expect(
      brought.logins[0].seed
        == "otpauth://totp/code?secret=GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ&algorithm=SHA1&digits=6&period=30"
    )
  }

  /// RFC 4648, section 10.
  @Test func base32() {
    let known = [
      "": "", "f": "MY", "fo": "MZXQ", "foo": "MZXW6", "foob": "MZXW6YQ", "fooba": "MZXW6YTB",
      "foobar": "MZXW6YTBOI",
    ]
    for (text, code) in known { #expect(PasswordsTransfer.base32(Data(text.utf8)) == code) }
  }

  @Test @MainActor func anotherActivityBringsNothing() async throws {
    #expect(try await PasswordsTransfer.take(NSUserActivity(activityType: "other")) == nil)
  }
}

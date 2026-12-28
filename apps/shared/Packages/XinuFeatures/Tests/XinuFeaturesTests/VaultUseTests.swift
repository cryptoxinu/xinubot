import Foundation
import Testing
import XinuProtocol
import XinuSigning
import XinuVerify

@testable import XinuCards
@testable import XinuFeatures

/// `card.words` (L82): what the card and its sheet say when a bot wants to sign in with a kept login.
@MainActor @Suite struct VaultUseWordsTests {
  private let samples = Samples()
  private let words = "Sign in with the login that you keep for this site"

  private func content(_ origin: String = "https://bank.example") -> ActionContent {
    samples.action(
      tool: "sign_in", operation: "sign_in",
      target: [
        "item": .string("itm_1"), "version": .integer(3), "account": .string("acc_bank"),
        "fields": .array([.string("user"), .string("password")]),
        "place": .object(["kind": .string("site"), "origin": .string(origin)]),
      ], payload: words)
  }

  private func card(offer: Bool = true) throws -> CardRecord {
    let content = content()
    guard
      case .approval(var body) = samples.approval(
        "act_1", content, payload: words, rule: "", floor: true, choices: [.once, .deny],
        expiresIn: 5)
    else { throw WrongBody() }
    body.vault = VaultUseShown(
      item: "itm_1", version: 3, kind: .login, title: "First Example Bank",
      hint: VaultHint(user: "sam@example.com"), fields: ["user", "password"],
      place: .site(SitePlace(origin: "https://bank.example")),
      offer: offer ? VaultWord(body: "{}", signature: "") : nil)
    return samples.card(.approval(body))
  }

  @Test func theActThePlaceAndWhatIsFilledIn() {
    let content = content()
    #expect(ActionWords.question(content) == "Sign in with your saved login?")
    #expect(ActionWords.act(content) == "Sign in once")
    #expect(ActionWords.place(content.target)?.words == "bank.example")
    #expect(ActionWords.account(content.target) == nil)
    let fields = ActionWords.fields(content)
    #expect(fields.map(\.id) == ["fields", "place"])
    #expect(fields[0].value == "User name\nPassword")
    #expect(
      ActionWords.prompt(content) == "Sign in with your saved login: bank.example")
  }

  /// What goes to a service or to a command says so, and never that it is typed into a page.
  @Test func aServiceAndACommandAreNamed() {
    func use(_ place: JSONObject) -> ActionContent {
      samples.action(
        tool: "vault", operation: "use",
        target: [
          "item": .string("itm_1"), "version": .integer(1), "fields": .array([.string("key")]),
          "place": .object(place),
        ], payload: "GET https://api.example/v1/me")
    }
    let service = use([
      "kind": .string("service"), "origin": .string("https://api.example"),
      "field": .string("x-key"),
    ])
    #expect(ActionWords.question(service) == "Use something from your vault?")
    #expect(ActionWords.place(service.target)?.words == "api.example")
    let command = use([
      "kind": .string("command"), "prefix": .array([.string("gpg"), .string("--import")]),
    ])
    #expect(ActionWords.question(command) == "Give something from your vault to a command?")
    #expect(ActionWords.place(command.target)?.words == "gpg --import")
    let place = VaultPlace.command(CommandPlace(prefix: ["gpg", "--import"]))
    #expect(UseWords.always(place) == "Always for “gpg --import”")
    #expect(UseWords.unseen(place).contains("without any network"))
  }

  /// What is unusual about an address stays on it.
  @Test func anotherPortIsSaid() {
    let port = content("https://bank.example:8443")
    #expect(ActionWords.place(port.target)?.words == "bank.example:8443")
    #expect(
      ActionWords.place(content("http://bank.example").target)?.words == "http://bank.example")
  }

  @Test func theLoginIsNamed() throws {
    let approval = try verify(card())
    let use = try #require(approval.vault)
    #expect(UseWords.item(use) == "First Example Bank\nsam@example.com")
    #expect(UseWords.always(use.place) == "Always at bank.example")
    #expect(approval.choices == [.once, .deny])
  }

  /// Without the word of Xinu Host there is nothing to allow, and "Not now" is still there.
  @Test func withoutAnOfferThereIsOnlyNo() throws {
    let model = try ApprovalModule.model(card(offer: false))
    let status = CardStatus(state: .open, canApprove: true)
    #expect(!ApprovalModule.actions(model, status).contains { $0.id == "review" })
    let able = try ApprovalModule.model(card())
    #expect(ApprovalModule.actions(able, status).contains { $0.id == "review" })
  }
}

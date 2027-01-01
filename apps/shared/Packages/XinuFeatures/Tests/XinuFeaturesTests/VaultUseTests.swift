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
    #expect(ActionWords.question(command) == "Give something from your vault to this command?")
    #expect(ActionWords.place(command.target)?.words == "gpg --import")
    let place = VaultPlace.command(CommandPlace(prefix: ["gpg", "--import"]))
    #expect(UseWords.always(place) == "Always for “gpg --import”")
    #expect(UseWords.unseen(place).contains("without any network"))
    #expect(UseWords.unseen(place).contains("thrown away"))
    let there = VaultPlace.command(CommandPlace(prefix: ["gpg"], cwd: "keys", folders: ["fld_1"]))
    #expect(UseWords.always(there) == "Always for “gpg in keys with 1 folder”")
  }

  /// R-728: a file and a model are named as what they are, and only of the file is it said that no model sees it.
  @Test func aFileAndAModelAreNamed() {
    func use(_ operation: String, _ place: JSONObject) -> ActionContent {
      samples.action(
        tool: "vault", operation: operation,
        target: [
          "item": .string("itm_1"), "version": .integer(1), "fields": .array([.string("number")]),
          "place": .object(place),
        ], payload: "made up")
    }
    let form = use("use", ["kind": .string("document"), "name": .string("form.pdf")])
    #expect(ActionWords.question(form) == "Write something from your vault into this file?")
    #expect(ActionWords.place(form.target)?.words == "form.pdf")
    let document = VaultPlace.document(DocumentPlace(name: "form.pdf"))
    #expect(UseWords.always(document) == "Always in a copy of “form.pdf”")
    #expect(UseWords.unseen(document).contains("no model sees it"))
    let read = use(
      "read",
      [
        "kind": .string("reader"), "provider": .string("made-up"), "name": .string("Made Up AI"),
      ])
    #expect(
      ActionWords.question(read) == "Let this AI model read something from your vault?")
    #expect(ActionWords.place(read.target)?.words == "Made Up AI")
    let far = VaultPlace.reader(ReaderPlace(provider: "made-up", name: "Made Up AI"))
    #expect(UseWords.unseen(far).contains("leaves your Mac, and Made Up AI sees it"))
    let near = VaultPlace.reader(ReaderPlace(provider: "local", name: "your Mac"))
    #expect(UseWords.unseen(near).contains("does not leave your Mac"))
  }

  private func purchase(_ total: Int = 1840, _ currency: String = "EUR") -> ActionContent {
    samples.action(
      tool: "buy", operation: "checkout",
      target: [
        "item": .string("itm_2"), "version": .integer(1),
        "fields": .array([.string("code"), .string("expiry"), .string("number")]),
        "place": .object(["kind": .string("site"), "origin": .string("https://shop.example")]),
        "payment": .object([
          "intent": .string("cart-1"), "total": .integer(Int64(total)),
          "currency": .string(currency),
        ]),
      ], payload: "Pay 18.40 EUR at shop.example with Card ending 4242.")
  }

  /// L83: the sum and the shop are the question, and the sum stands on the button.
  @Test func aPurchaseSaysItsSumAndItsShop() {
    let content = purchase()
    #expect(ActionWords.question(content) == "Pay 18.40 EUR?")
    #expect(ActionWords.act(content) == "Pay 18.40 EUR")
    #expect(ActionWords.place(content.target)?.words == "shop.example")
    #expect(ActionWords.prompt(content) == "Pay 18.40 EUR: shop.example")
    #expect(ActionWords.fields(content).map(\.id) == ["fields", "place"])
    #expect(ActionWords.act(purchase(121_840)) == "Pay 1,218.40 EUR")
    #expect(ActionWords.act(purchase(1_500_005)) == "Pay 15,000.05 EUR")
    #expect(ActionWords.act(purchase(1840, "JPY")) == "Pay 1,840 JPY")
    #expect(UseWords.unseen(shop, isCard: true).contains("presses the button once"))
  }
  /// A currency that is none never gets into the question.
  @Test func anOddCurrencyStandsAmongTheFacts() {
    let content = purchase(1840, "E R")
    #expect(ActionWords.act(content) == "Pay once")
    #expect(ActionWords.fields(content).contains { $0.id == "payment" })
  }
  private let shop = VaultPlace.site(SitePlace(origin: "https://shop.example"))

  /// The place that the owner keeps it for stands beside one that only looks like it.
  @Test func anotherPlaceIsNamedBesideTheOwn() {
    func use(_ kept: [VaultPlace]?) -> VaultUseShown {
      VaultUseShown(
        item: "itm_1", version: 1, kind: .key, title: "Robot service", hint: VaultHint(),
        fields: ["key"],
        place: .service(ServicePlace(origin: "https://api.examp1e.org", field: "x-key")),
        keptFor: kept)
    }
    let own = VaultPlace.service(ServicePlace(origin: "https://api.example.org", field: "x-key"))
    #expect(
      UseWords.elsewhere(use([own]))
        == "You keep it for api.example.org. This is another place: api.examp1e.org.")
    #expect(UseWords.elsewhere(use(nil)) == nil)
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

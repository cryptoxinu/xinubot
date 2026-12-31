import Look
import SwiftUI
import Testing
import XinuCardsTesting
import XinuDemo
import XinuProtocol
import XinuSync
import XinuVerify

@testable import XinuCards
@testable import XinuFeatures

/// L83 in the app: the sheet of one purchase, beside the pictures of it in `Pictures`.
@MainActor @Suite struct PurchaseTests {
  private let samples = Samples()
  nonisolated private static let sizes: [DynamicTypeSize] =
    Size.target == Size.touch ? [.large, .accessibility5] : [.large]

  private static let bill = """
    Pay 18.40 EUR at shop.example with Travel card ending 4242.
    What the page says is bought:
    - 2 × Blue mug: 14.50 EUR
    Beside it:
    - Shipping: 3.90 EUR
    It goes to: Robin Canary, 1 Sample Street, Springfield
    The button that is pressed: “Place order”
    Left without a tick: “Save this card for next time”
    """

  private func card() throws -> CardRecord {
    let shop = VaultPlace.site(SitePlace(origin: "https://shop.example"))
    let content = samples.action(
      tool: "buy", operation: "checkout",
      target: [
        "item": .string("itm_card"), "version": .integer(1),
        "fields": .array([.string("code"), .string("expiry"), .string("number")]),
        "place": .object(["kind": .string("site"), "origin": .string("https://shop.example")]),
        "payment": .object([
          "intent": .string("cart-1"), "total": .integer(1840), "currency": .string("EUR"),
        ]),
      ], payload: Self.bill)
    guard
      case .approval(var body) = samples.approval(
        "act_01JZ0000000000000000000005", content, payload: Self.bill, rule: "", floor: true,
        choices: [.once, .deny], expiresIn: 5)
    else { throw WrongBody() }
    body.vault = VaultUseShown(
      item: "itm_card", version: 1, kind: .card, title: "Travel card",
      hint: VaultHint(ending: "4242"), fields: ["code", "expiry", "number"], place: shop,
      offer: VaultWord(body: "{}", signature: ""))
    return samples.card(.approval(body))
  }

  @Test(arguments: Self.sizes) func pictures(size: DynamicTypeSize) async throws {
    let (_, workspace) = try await open(.empty)
    let card = try card()
    let item = SigningItem(request: .decision(try verify(card), .once), card: card)
    let model = SigningModel(item, workspace: workspace) {}
    await model.load()
    model.end(of: model.reading, isVisible: true)
    let view = VStack(alignment: .leading, spacing: 0) {
      SigningPage(
        model: model, stage: Stage(host: workspace, catalog: Catalog(registrations)),
        workspace: workspace, bots: [])
      SigningFoot(model: model, isLive: true, turn: { _ in }, toEnd: {})
    }
    .padding(Space.page)
    let problems = LookPicture.check(
      view, "purchase-\(size == .large ? "usual" : "largest")", size: size)
    #expect(problems.isEmpty, "\(problems.joined(separator: "\n"))")
  }
}

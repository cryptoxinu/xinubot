import Foundation
import Look
import Testing
import XinuProtocol

@testable import XinuFeatures

/// The words of the signing sheet, made only from what gets signed.
@MainActor @Suite struct SheetWordsTests {
  private let samples = Samples()

  @Test(arguments: [
    ("draft_message", "send", "Send this mail?", "Send mail"),
    ("calendar", "create", "Create this event?", "Create event"),
    ("sign_in", "use", "Sign in?", "Sign in once"),
    ("files_write", "trash", "Put this file in the Trash?", "Put in the Trash"),
    ("mcp:notes:make a note", "call", "Use “make a note” of the add-on “notes”?", "Do this once"),
  ]) func aQuestionAndItsPill(tool: String, operation: String, question: String, pill: String) {
    let content = samples.action(tool: tool, operation: operation)
    #expect(ActionWords.question(content) == question)
    #expect(ActionWords.act(content) == pill)
  }

  @Test func aPurchaseSaysItsSum() {
    let content = samples.action(
      tool: "buy", operation: "checkout",
      target: ["origin": .string("https://shop.example"), "total": .string("1,218.40 EUR")])
    #expect(ActionWords.question(content) == "Pay 1,218.40 EUR?")
    #expect(ActionWords.act(content) == "Pay 1,218.40 EUR")
    #expect(!ActionWords.fields(content.target).contains { $0.id == "total" })
  }

  /// A sum that is no plain number with its currency never gets into the question. It is shown as it is.
  @Test(arguments: [
    "18.40", "EUR", "18.40 EUR and more", "about 18 EUR", "1٨.40 EUR", "18.40\nEUR", "",
  ])
  func anOddSumIsNotTheQuestion(total: String) {
    let content = samples.action(
      tool: "buy", operation: "checkout", target: ["total": .string(total)])
    #expect(ActionWords.question(content) == "Pay at this shop?")
    #expect(ActionWords.act(content) == "Pay once")
    #expect(ActionWords.fields(content.target).contains { $0.id == "total" } == !total.isEmpty)
  }

  @Test func thePillsOfTheHouse() {
    let removed = OwnerBody.houseRemove(
      OwnerHouseRemove(expiresAt: 0, epoch: 1, deviceId: "", nonce: ""))
    #expect(OwnerWords.act(removed) == "Remove the house")
    let harmless = OwnerBody.houseNoHeat(
      OwnerHouseNoHeat(
        expiresAt: 0, epoch: 1, deviceId: "", nonce: "", part: "", name: "Desk plug"))
    #expect(OwnerWords.title(harmless) == "Let Desk plug go on without your signature")
    #expect(OwnerWords.act(harmless) == "Let it go on")
  }

  /// What the line below the question leaves out has to stand among the facts.
  @Test func thePlaceLeavesNothingOut() throws {
    let plain = try #require(ActionWords.place(["origin": .string("https://shop.example")]))
    #expect(plain.words == "shop.example" && plain.key == "origin")
    for (key, address) in [
      ("url", "https://shop.example/pay?to=someone"), ("origin", "http://shop.example"),
      ("origin", "https://shop.example:8443"), ("url", "https://me@shop.example"),
    ] {
      let place = try #require(ActionWords.place([key: .string(address)]))
      #expect(place.words == "shop.example" && place.key == nil, "\(address)")
    }
    let everyone = try #require(
      ActionWords.place(["to": .array([.string("a@one.example"), .string("b@two.example")])]))
    #expect(everyone.words == "a@one.example\nb@two.example")
  }

  @Test func aPermissionNamesItsExactConversation() {
    let subject = Subject.conversation(
      ConversationSubject(
        account: "me@example.com", conversation: "c_1",
        recipients: ["mara@one.example", "lea@two.example"]
      ))
    let grant = samples.grant(samples.action(), subject)
    let fields = GrantWords.fields(grant, bot: "Poppy", now: Date(), saysCovers: false)
    let place = fields.first { $0.id == "Where" }?.value ?? ""
    #expect(place.contains("mara@one.example") && place.contains("lea@two.example"))
    #expect(fields.first { $0.id == "Who" }?.value.contains("no other bot") == true)
  }

  @Test func onlyAFewWordsStandBesideTheirName() {
    #expect(ShortText.of("customer 7700") == "customer 7700")
    #expect(ShortText.of("one\n\ntwo") == nil)
    #expect(ShortText.of("1\n2\n3\n4") == nil)
    #expect(ShortText.of(String(repeating: "a", count: 200)) == nil)
  }

  @Test(arguments: [
    ("northbenk.example", "northbank.example", "e", "a"), ("a.example", "a.example", "", ""),
    ("northbannk.example", "northbank.example", "n", ""),
    ("pay-shop.example", "shop.example", "pay-", ""),
  ]) func theLettersThatDifferAreMarked(asking: String, belongs: String, one: String, other: String)
  {
    let (first, second) = LookAlikeSheet.marked(asking, belongs)
    #expect(String(first.characters) == asking && String(second.characters) == belongs)
    let marked = first.runs.filter { $0.backgroundColor != nil }
      .map { String(first[$0.range].characters) }.joined()
    let line = second.runs.filter { $0.underlineStyle != nil }
      .map { String(second[$0.range].characters) }.joined()
    #expect(marked == one && line == other)
  }
}

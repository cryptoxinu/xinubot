import Testing

@testable import XinuCards

/// A row of a comparison is read aloud as one sentence, with the same facts as the columns.
@MainActor @Suite struct OfferTableTests {
  @Test func aPickedRowSaysItsSumAndItsFees() {
    let offer = Offer(
      "Larkwing award", source: "larkwing.example", price: "42,000 pts", fees: "96 EUR",
      total: "42,000 pts + 96 EUR", seen: "9:52", isPick: true)
    #expect(
      OfferTable.words(offer)
        == "Larkwing award, 42,000 pts + 96 EUR, fees 96 EUR, larkwing.example, seen 9:52, picked")
  }

  @Test func aRowWithoutAPriceSaysWhy() {
    let offer = Offer(
      "Kestrel", source: "kestrel.example", price: "1 EUR", fees: "2 EUR", seen: "9:53",
      notChecked: "The site did not load")
    #expect(
      OfferTable.words(offer) == "Kestrel, The site did not load, kestrel.example, seen 9:53")
  }
}

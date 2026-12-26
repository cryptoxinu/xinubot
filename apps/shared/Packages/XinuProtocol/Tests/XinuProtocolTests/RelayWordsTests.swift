import Testing
import XinuProtocol
import XinuWords

@Suite("link.words") struct RelayWordsTests {
  private let free = LinkRelay(kind: .free, url: "https://free.example/")
  private let own = LinkRelay(kind: .own, url: "https://own.example/")

  private func view(
    _ relays: [LinkRelay], _ choice: LinkChoice = .auto, ownOn: Bool? = nil,
    refused: Bool? = nil, clockOff: Bool? = nil, spent: Bool = false
  ) -> LinkView {
    LinkView(
      choice: choice, rev: 1, relays: relays, freeOn: true, ownOn: ownOn, ownRefused: refused,
      clockOff: clockOff, spent: spent)
  }

  @Test func withoutARelayOfOnesOwnThereIsNothingToChoose() {
    let alone = view([free])
    #expect(alone.choices.isEmpty && alone.ownLine == nil)
    #expect(alone.freeLine == "iroh's free relay is ready")
    #expect(
      view([free, own]).choices.map(\.name)
        == ["Automatic", "Our relay only", "iroh's free relay only"])
  }

  @Test func ourRelaySaysTheOneThingThatMatters() {
    let both = [free, own]
    #expect(view(both, ownOn: true).ownLine == "Our relay is ready")
    #expect(view(both, ownOn: false).ownLine == "Our relay does not answer")
    #expect(
      view(both, ownOn: false, spent: true).ownLine
        == "Our relay has used its share for this month")
    #expect(
      view(both, ownOn: false, refused: true, spent: true).ownLine
        == "Our relay does not know this Mac")
    #expect(
      view(both, ownOn: false, refused: true, clockOff: true).ownLine
        == "Our relay refuses this Mac, because its clock is wrong")
  }

  @Test func aRelayIsAloneOnlyWhereAnotherOneCouldTakeOver() {
    let both = [free, own]
    #expect(view(both, .own).only == .own && view(both, .free).only == .free)
    #expect(view(both).only == nil && view(both, .unknown("later")).only == nil)
    #expect(view([free], .own).only == nil && view([own], .own).only == nil)
  }

  @Test func figuresAreRoundedDownAndPricesAreWhole() {
    let spend = LinkSpend(
      month: "2026-12", bytes: 3_290_000_000, limit: 20_000_000_000, most: 25_000_000_000,
      cents: 106, moreCents: 25)
    #expect(spend.used == "3.2 of 20 GB this month")
    #expect(spend.estimate == "About $1.06 for the whole month")
    #expect(spend.step == "5 GB" && spend.stepPrice == "$0.25")
    let full = LinkSpend(
      month: "2026-12", bytes: 0, limit: 40_000_000_000, most: 40_000_000_000, cents: 90,
      moreCents: 0)
    #expect(full.step == nil && full.used == "0 of 40 GB this month")
  }
}

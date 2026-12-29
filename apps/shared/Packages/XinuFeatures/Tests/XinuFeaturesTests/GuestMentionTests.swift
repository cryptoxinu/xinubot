import Testing
import XinuProtocol

@testable import XinuFeatures

@Suite("phone.guest_mentions") struct GuestMentionTests {
  @Test func onlyAnOwnersTrailingMentionOffersFiles() {
    func query(_ text: String, _ spans: [TextSpan] = []) -> String? {
      Mentions.fileQuery(UnsentText(text: text, ranges: spans, attachments: []))
    }
    #expect(query("Read @") == "")
    #expect(query("Pasted @May", [TextSpan(start: 0, end: 6, kind: .pasted)]) == "May")
    #expect(query("Text @May", [TextSpan(start: 6, end: 9, kind: .quoted)]) == nil)
    #expect(query("Check @May totals.pdf") == "May totals.pdf")
    #expect(query("a@example.org") == nil)
    #expect(query("@[maps] ") == nil)
    #expect(query("@May", [TextSpan(start: 0, end: 4, kind: .pasted)]) == nil)
    #expect(query("@May", [TextSpan(start: 0, end: 4, kind: .quoted)]) == nil)
  }

  private static func bot(_ slug: Slug, _ name: String) -> BotRecord {
    BotRecord(slug: slug, name: name, state: .active, primary: false, spaces: ["personal"])
  }

  private static let home = bot("atlas", "Home")
  private static let maps = bot("maps", "Atlas")
  private static let bots = [home, maps]

  private func help(_ text: String, _ ranges: [TextSpan]) -> Mentions.Help {
    Mentions.help(
      for: UnsentText(text: text, ranges: ranges, attachments: []),
      among: Self.bots, besides: "atlas", in: "personal")
  }

  @Test func aNameSharedWithTheCurrentSlugCanStillBeCompleted() {
    #expect(help("Ask @Atlas", []) == .choices([Self.maps]))
    #expect(Mentions.label(for: Self.maps, among: Self.bots) == "Atlas @maps")
    #expect(Mentions.completed("Ask @At", with: Self.maps, among: Self.bots) == "Ask @[maps] ")
    #expect(help("Ask @maps", []) == .none)
  }

  @Test func aLongerNameCannotTakeOverACompletedCall() {
    let maps = Self.bot("maps", "Maps")
    let queued = Mentions.completed("@Ma", with: maps, among: [Self.home, maps]) + "help me"
    #expect(queued == "@[maps] help me")
    let helper = Self.bot("helper", "Maps Help")
    let bots = [Self.home, maps, helper]
    let choices = Mentions.offered(for: "@Maps", among: bots, besides: "atlas", in: "personal")
    #expect(choices.contains(maps) && choices.contains(helper))
    #expect(Mentions.label(for: maps, among: bots) == "Maps")
    #expect(Mentions.completed("@Ma", with: maps, among: bots) + "help me" == queued)
    #expect(Mentions.completed("@Ma", with: helper, among: bots) == "@[helper] ")
  }

  @Test func aPrefixOfTheCurrentBotsNameUsesTheGuestsSlug() {
    let maps = Self.bot("guide", "Maps")
    let bots = [Self.bot("atlas", "MAPS Help"), maps]
    #expect(Mentions.label(for: maps, among: bots) == "Maps @guide")
    #expect(Mentions.completed("Ask @Ma", with: maps, among: bots) == "Ask @[guide] ")
  }

  @Test(arguments: ["Maps,", "Maps, Help", "[maps] Help"])
  func punctuationInAnotherNameCannotTakeOverAChoice(_ name: String) {
    let maps = Self.bot("maps", "Maps")
    let bots = [Self.home, maps, Self.bot("helper", "Maps Help"), Self.bot("more", name)]
    let choices = Mentions.offered(for: "@Ma", among: bots, besides: "atlas", in: "personal")
    #expect(choices.contains(maps))
    let completed = Mentions.completed("@Ma", with: maps, among: bots)
    #expect(completed == "@[maps] ")
    #expect(Mentions.offered(for: completed, among: bots, besides: "atlas", in: "personal").isEmpty)
  }

  @Test func aDisplayNameCannotIntroduceASecondCall() {
    let guest = Self.bot("guide", "Guide @maps")
    #expect(Mentions.completed("@gu", with: guest, among: Self.bots + [guest]) == "@[guide] ")
  }

  @Test func aNameThatLooksLikeAChoiceIsOfferedWithItsOwnSlug() {
    let guest = Self.bot("guide", "[maps]")
    let bots = Self.bots + [guest]
    let choices = Mentions.offered(for: "@[ma", among: bots, besides: "atlas", in: "personal")
    #expect(choices == [guest])
    #expect(Mentions.label(for: guest, among: bots) == "[maps] @guide")
    #expect(Mentions.completed("@[ma", with: guest, among: bots) == "@[guide] ")
  }

  @Test func anotherGuestsSlugAlsoCounts() {
    let guide = Self.bot("guide", "MAPS")
    let bots = Self.bots + [guide]
    #expect(Mentions.completed("@ma", with: guide, among: bots) == "@[guide] ")
    // Neither @Atlas nor @maps can address the maps bot alone, but a tap still can.
    let choices = Mentions.offered(for: "@at", among: bots, besides: "atlas", in: "personal")
    #expect(choices == [Self.maps])
    #expect(Mentions.completed("@at", with: Self.maps, among: bots) == "@[maps] ")
  }

  @Test func copiedMentionsDoNotAskForACompletionOrAWarning() {
    let copied = TextSpan(start: 0, end: 3, kind: .pasted)
    #expect(help("@At", [copied]) == .none)
    #expect(help("@At mail me@maps", [copied]) == .none)
    #expect(help("@At and @ma", [copied]) == .copied)
  }

  @Test func aQuoteBlocksEvenAMentionWrittenSeparately() {
    let quote = "“🗺️ @maps”"
    let quoted = TextSpan(start: 0, end: quote.utf16.count, kind: .quoted)
    #expect(help(quote, [quoted]) == .none)
    #expect(help(quote + "\n@ma", [quoted]) == .copied)
    #expect(help(quote + "\n@maps can you help?", [quoted]) == .copied)
    #expect(help("@ma", []) == .choices([Self.maps]))
  }

  @Test func pastingAfterCompletionChangesTheRouteOnlyIfThePasteWillBeSent() {
    let start = "@[maps] ".utf16.count
    let pasted = TextSpan(start: start, end: start + 2, kind: .pasted)
    #expect(help("@[maps] go", [pasted]) == .copied)
    #expect(help("@[maps]   ", [pasted]) == .none)
    #expect(help("  @ma", [TextSpan(start: 0, end: 2, kind: .pasted)]) == .choices([Self.maps]))
  }

  @Test func aCompletionNeverOverwritesPastedSpaceInsideTheName() {
    let draft = UnsentText(
      text: "@City ", ranges: [TextSpan(start: 5, end: 6, kind: .pasted)], attachments: [])
    let bots = Self.bots + [Self.bot("guide", "City Guide")]
    #expect(Mentions.help(for: draft, among: bots, besides: "atlas", in: "personal") == .none)
  }
}

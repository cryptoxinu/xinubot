import Foundation
import Look
import SwiftUI
import Testing
import XinuCompat
import XinuDemo
import XinuProtocol
import XinuSpeechTesting
import XinuStore
import XinuVaultBox

@testable import XinuFeatures
@testable import XinuSync

private func name(_ slug: Slug) -> String { slug.capitalized }
private func site(_ host: String) -> VaultPlace { .site(SitePlace(origin: "https://\(host)")) }

/// The words that say what bots may do (`choice.starts_ask`, rule 18), and the sums of a card (`card.figures`).
@Suite struct VaultWordsTests {
  private static let now = Date(timeIntervalSince1970: 1_798_800_000)

  private func says(
    _ kind: VaultKind, _ choice: VaultChoice, _ places: [VaultPlace] = [site("netflix.example")],
    bots: [Slug] = ["mara"], limit: CardLimit? = nil
  ) -> String {
    VaultWords.plain(
      VaultWords.sentence(
        kind,
        VaultWish(
          choice: choice, places: places, everyBot: bots.isEmpty, bots: bots, limit: limit),
        name: name))
  }

  @Test func theSentenceIsMadeOfTheItem() {
    #expect(says(.login, .always) == "Mara can sign in at netflix.example without asking.")
    #expect(says(.login, .ask) == "Mara asks each time.")
    #expect(says(.login, .never) == "Only you can open this. Bots can’t use it.")
    let kim = VaultPlace.person(PersonPlace(account: "acc_1", handle: "Kim"))
    #expect(says(.identity, .always, [kim]) == "Mara can send it to Kim without asking.")
    let limit = CardLimit(perPurchase: 10_000, currency: "EUR")
    #expect(
      says(.card, .always, [site("shop.example")], limit: limit)
        == "Mara can pay up to \(VaultWords.money(10_000, "EUR")) at shop.example without asking.")
  }

  @Test func severalAreNamedAndCounted() {
    let three = ["mara", "poppy", "post"]
    #expect(says(.login, .ask, bots: three) == "Mara and 2 others ask each time.")
    #expect(says(.login, .ask, bots: ["mara", "post"]) == "Mara and 1 other ask each time.")
    #expect(says(.login, .ask, bots: []) == "Every bot asks each time.")
    #expect(
      says(.login, .always, [site("a.example"), site("b.example"), site("c.example")], bots: [])
        == "Every bot can sign in at a.example and 2 others without asking.")
  }

  /// No kind lacks "Always", each starts at "Ask me", and no line reads "Always for this".
  @Test(arguments: VaultKind.known) func everyKindHasAllThree(kind: VaultKind) {
    for choice in VaultWords.choices {
      #expect(!says(kind, choice).isEmpty)
      #expect(!says(kind, choice).contains("Always for this"))
    }
    #expect(says(kind, .always).hasSuffix("without asking."))
    #expect(!VaultWords.fields(kind).isEmpty && VaultWords.kind(kind) != "Something else")
  }

  @Test func whatCanCostSomethingIsSaid() {
    let items = DemoVault.items(now: Self.now)
    #expect(items.filter { VaultWords.risk($0) != nil }.map(\.title) == ["Visa", "Northbank"])
    var mail = items[0]
    mail.places = [site("accounts.google.com")]
    #expect(VaultWords.risk(mail) != nil)
    mail.places = [site("notgoogle.com")]
    #expect(VaultWords.risk(mail) == nil)
  }

  /// `card.figures`
  @Test func theMonthIsTheSumOfItsRows() {
    func use(_ days: Double, _ end: VaultUseEnd, _ amount: Int?, _ currency: String = "EUR")
      -> VaultUse
    {
      VaultUse(
        at: (Self.now - days * 86_400).millis, bot: "mara", place: "shop.example", end: end,
        amount: amount, currency: amount == nil ? nil : currency)
    }
    var calendar = Calendar(identifier: .gregorian)
    calendar.timeZone = .gmt
    // The first of January 2027 at 10:40.
    let log = [
      use(0, .done, 1250), use(0.1, .pending, 800), use(0.2, .notPaid, 9900),
      use(0.3, .failed, 100), use(0.4, .done, 300, "USD"), use(2, .done, 7700),
    ]
    let month = VaultWords.month(log, now: Self.now, calendar: calendar)
    #expect(month.count == 5)
    #expect(
      VaultWords.thisMonth(log, now: Self.now, calendar: calendar)
        == [VaultWords.money(2050, "EUR"), VaultWords.money(300, "USD")])
    #expect(VaultWords.end(use(0, .notPaid, 9900)) == "Not paid")
    #expect(VaultWords.end(use(0, .notKnown, nil)) == "Not known")
  }

  @Test func limitsAreInTheMoneyOfTheRegion() {
    let limit = VaultWords.firstLimit("EUR")
    #expect([limit.perPurchase, limit.perMonth] == [10_000, 50_000])
    #expect(VaultWords.unit("JPY") == 1 && VaultWords.unit("KWD") == 1000)
    #expect(VaultWords.limit(nil) == "any amount")
    #expect(VaultWords.limit(CardLimit(currency: "EUR")) == "any amount")
  }

  @Test func aCardNumberReadsInFours() {
    #expect(
      VaultWords.grouped("number", .card, "4000123456789010") == "4000 1234 5678 9010")
    #expect(VaultWords.grouped("number", .card, "4000 1234-5") == "4000 1234 5")
    #expect(VaultWords.grouped("number", .bank, "0012347700") == "0012347700")
  }

  @Test func aLoginHasTheLetterOfItsNameOnTheColourOfItsSite() throws {
    let items = DemoVault.items(now: Self.now)
    let cinema = try #require(items.first { $0.title == "Harbour Cinema" })
    guard case .letter(let letter, let ground) = VaultWords.face(cinema),
      case .letter(_, let other) = VaultWords.face(.login, "Kino", site: "cinema.example"),
      case .letter(let first, _) = VaultWords.face(.login, "“Kino”")
    else {
      Issue.record("a login has a letter")
      return
    }
    #expect(letter == "H" && ground == other)
    #expect(first == "K")
  }

  /// L81b takes the line away, and this with it.
  @Test func theOwnerIsToldThatNothingRealBelongsHereYet() throws {
    let line = try #require(VaultWords.notYet)
    #expect(line.hasPrefix("Don’t save real passwords or cards yet: if this "))
  }

  @Test func aPlaceIsASite() {
    #expect(VaultWords.origin(" Shop.example/basket ") == "https://shop.example")
    #expect(VaultWords.origin("https://shop.example:8443/x") == "https://shop.example:8443")
    // `http` is no other way of writing `https`: it is taken at home, and said (VK-8).
    #expect(VaultWords.origin("http://shop.example") == nil)
    #expect(VaultWords.siteNote("http://shop.example")?.contains("https://") == true)
    #expect(VaultWords.origin("http://printer.example.local") == "http://printer.example.local")
    #expect(VaultWords.siteNote("http://printer.example.local")?.contains("not protected") == true)
    #expect(VaultWords.siteNote("bücher.example")?.contains("xn--bcher-kva.example") == true)
    #expect(VaultWords.siteNote("shop.example") == nil && VaultWords.siteNote("sho") == nil)
    for text in ["", "shop", "sam@shop.example", "ftp://shop.example", "shop example", ".example"] {
      #expect(VaultWords.origin(text) == nil, "\(text)")
    }
  }

  /// `copy.expires`, and the times of a value.
  @Test func theTimesAreThoseOfTheRules() {
    #expect(ShownValues.copyTime == .seconds(60) && Typed.patience == .seconds(120))
    #expect(VaultDesk.usualTime == 60 && VaultDesk.times == [15, 30, 60, 120])
    #expect(ShowTime.seconds(100_000) == 60 && ShowTime.seconds(15) == 15)
  }

  /// `expiry.line`: the same dates as `expiry.test.ts`.
  @Test func aDateIsReadInTheWaysInWhichPeopleWriteIt() {
    for words in [
      "2031-02-28", "2031-02", "28.2.2031", "2/28/2031", "28/2/2031", "28 Feb 2031",
      "February 28, 2031", "Feb 2031", " 02/31 ", "2 / 2031",
    ] {
      // The first moment of March 2031.
      #expect(Expiry.end(words) == Date(timeIntervalSince1970: 1_930_089_600), "\(words)")
    }
    for words in ["", "soon", "13/27", "2031-02-30", "4711", "Moon 2031"] {
      #expect(Expiry.end(words) == nil, "\(words)")
    }
  }

  @Test func aPaperPastItsDateSaysSoOnItsPage() throws {
    var item = VaultItem(
      id: "itm_1", space: "personal", kind: .identity, title: "Passport", hint: VaultHint(),
      fields: [], places: [], everyBot: true, bots: [], version: 1, choice: .ask, count: 1,
      isProvisional: false, uses: 0, createdAt: 0, updatedAt: 0)
    func says(_ date: String) -> String? {
      item.fields = [VaultFieldShown(name: "expiry", secret: false, value: date)]
      return Expiry.line(item, now: Self.now)
    }
    #expect(says("2026-12-31") == "It ran out: 2026-12-31.")
    #expect(says("2027-06-01") == "It runs out: 2027-06-01.")
    #expect(says("2029-06-01") == nil && says("one day") == nil)
  }

  /// `read.aloud`: a password letter by letter, and a note as it stands.
  @Test func aValueIsReadSoThatItCanBeWrittenDown() {
    #expect(ReadAloud.words("password", "aB-4") == "a, capital B, dash, 4")
    #expect(ReadAloud.words("number", "L8 9") == "capital L, 8, space, 9")
    #expect(ReadAloud.words("text", "Alarm 4711") == "Alarm 4711")
    #expect(!ReadAloud.isOn)
  }

  /// What is kept here can be older than what the Mac has, and nobody may take it for the present one.
  @Test func anEarlierValueNamesItsDay() {
    let day = Self.now.formatted(.dateTime.day().month(.wide).year())
    #expect(
      VaultWords.earlier(ShownItem.Earlier(since: Self.now))
        == "This is an earlier one, from \(day). The present one needs a connection to your Mac.")
    #expect(
      VaultWords.earlier(ShownItem.Earlier(since: nil)).hasPrefix("This is an earlier one. "))
  }

  @Test func thePromptForANewValueSaysWhatIsSigned() {
    var item = DemoVault.items(now: Self.now)[0]
    item.places.append(site("other.example"))
    #expect(
      VaultWords.again(item, name: name)
        == "Northern Market has a new value. Poppy can sign in at market.example and other.example without asking."
    )
  }

  /// `show.pictures`: where the system can still take a picture of a value, the screen says so.
  @Test func thePageSaysWherePicturesShowIt() {
    #expect(VaultWords.pictures([]) == nil)
    #expect(VaultWords.pictures([.sharing]) != nil)
  }
}

@Suite struct InTheWayTests {
  @Test func theFirstOneCanBeShownBeforeTheVaultIsSetUp() {
    var item = DemoVault.items(now: Date(timeIntervalSince1970: 1_798_800_000))[0]
    item.isProvisional = true
    var content = VaultContent()
    #expect(InTheWay(item, content, isLive: true, setsUp: true) == nil)
    // A build that sets up no vault says so, and offers no button that would only fail.
    content.isRead = true
    #expect(InTheWay(item, content, isLive: true, setsUp: false)?.stops == true)
    // Afterwards it is a matter of a moment, and a device without the key cannot help itself.
    (content.isSetUp, content.opens) = (true, true)
    #expect(InTheWay(item, content, isLive: true, setsUp: true)?.stops == true)
    item.isProvisional = false
    #expect(InTheWay(item, content, isLive: true, setsUp: true) == nil)
    #expect(InTheWay(item, content, isLive: false, setsUp: true)?.stops == false)
    content.kept = [item.id]
    #expect(InTheWay(item, content, isLive: false, setsUp: true) == nil)
    content.opens = false
    #expect(InTheWay(item, content, isLive: true, setsUp: true)?.stops == true)
  }
}

@Suite struct TypedTests {
  @Test func onlyWhatWasTypedGoes() {
    let fields = VaultWords.fields(.login)
    var typed = Typed()
    typed["user"] = " sam "
    #expect(!typed.hasSecret(fields))
    typed["password"] = "Heron#Mast77"
    typed["seed"] = "  "
    #expect(typed.hasSecret(fields))
    #expect(typed.given(fields).map(\.name) == ["user", "password"])
    #expect(typed.given(fields).first?.value == "sam")
    typed.forget()
    #expect(typed.isEmpty)
  }

  /// A password can begin or end with a space, and without it the site says that it is wrong.
  @Test func aSecretGoesExactlyAsItWasTyped() {
    let fields = VaultWords.fields(.login)
    var typed = Typed()
    func password() -> String? { typed.given(fields).first { $0.name == "password" }?.value }
    for exact in [" Heron#Mast77", "Heron#Mast77 ", "\tHeron \u{a0}", "Heron\nMast"] {
      typed["password"] = exact
      #expect(password() == exact)
    }
    // The end of a line that was copied whole is no part of it.
    for end in ["\n", "\r\n", "\r"] {
      typed["password"] = "Heron#Mast77 " + end
      #expect(password() == "Heron#Mast77 ")
    }
    typed["password"] = " \n"
    #expect(password() == nil && !typed.hasSecret(fields))
  }
}

/// The control from the first tap until the choice holds, on a whole app with the invented daemon.
@MainActor @Suite struct ChooserTests {
  private func open() async throws -> (Demo, Workspace) {
    let demo = try await Demo(.empty)
    try await DemoVault(demo.daemon).fill()
    await demo.client.start()
    guard case .open(let workspace) = demo.client.phase else { throw CancellationError() }
    try await eventually { workspace.secrets.content.items.count == 7 }
    return (demo, workspace)
  }

  private func eventually(_ holds: () async -> Bool) async throws {
    for _ in 0..<2000 {
      if await holds() { return }
      try await Task.sleep(for: .milliseconds(5))
    }
    Issue.record("waited in vain")
  }

  private func prompts(_ demo: Demo) -> [String] { demo.vault.state.withLock { $0.prompts } }

  private func withRenewal() async throws -> (Demo, VaultDesk) {
    let (demo, workspace) = try await open()
    let desk = try #require(workspace.secrets)
    try await desk.save(
      VaultGivenItem(
        kind: .login, site: "https://market.example",
        fields: [
          VaultGivenField(name: "user", value: "sam@example.com"),
          VaultGivenField(name: "password", value: "otter-cabin-79"),
        ], space: "personal"))
    try await eventually { desk.content.renewed == [DemoVault.id(1)] }
    return (demo, desk)
  }

  private func reminder(_ desk: VaultDesk) -> VaultCall? {
    VaultCall.all(desk.content, [], canApprove: true).first { $0.id == "turn_on" }
  }

  @Test func keepingAskMeSignsOnlyForTheItemThatWaits() async throws {
    let (demo, desk) = try await withRenewal()
    let (market, visa) = (DemoVault.id(1), DemoVault.id(3))
    await demo.daemon.restoreVault()
    desk.refresh()
    try await eventually { reminder(desk) == .turnOn(2, .both) }
    let chooser = Chooser(market, desk: desk, name: name)
    let before = try #require(chooser.item)
    let other = try #require(desk.item(visa))
    #expect(before.choice == .ask && before.version == 2)

    let cinema = Chooser(DemoVault.id(2), desk: desk, name: name)
    cinema.pick(.ask)
    #expect(!cinema.isBusy)
    chooser.pick(.always)
    chooser.pick(.ask)
    #expect(!chooser.asks && !chooser.isBusy && prompts(demo).isEmpty)
    #expect(reminder(desk) == .turnOn(2, .both))

    chooser.pick(.ask)
    try #require(chooser.isBusy)
    chooser.pick(.ask)
    try await eventually { !chooser.isBusy && reminder(desk) == .turnOn(1, .restore) }
    #expect(desk.content.wereAlways == [visa] && desk.content.renewed.isEmpty)
    #expect(desk.item(visa) == other)
    let after = try #require(chooser.item)
    #expect(VaultWish(of: after) == VaultWish(of: before))
    #expect(after.count == before.count + 1 && after.version == before.version)
    #expect(await demo.daemon.openToTheMac.isEmpty)
    let choices = await demo.daemon.seen.filter { $0.path.hasSuffix("/choice") }
    #expect(choices.map(\.path) == ["/vault/items/\(market)/choice"])
    let post = try #require(choices.first)
    let request = try JSONDecoder().decode(VaultChoiceRequest.self, from: post.body)
    #expect(request.authority != nil)
    chooser.pick(.ask)
    #expect(!chooser.isBusy && prompts(demo).count == 1)
    await demo.client.wipe()
  }

  @Test func keepingAskMeCanBeCancelledAndTriedAgain() async throws {
    let (demo, desk) = try await withRenewal()
    let market = DemoVault.id(1)
    let chooser = Chooser(market, desk: desk, name: name)
    let before = try #require(chooser.item)
    demo.vault.state.withLock { $0.nextPrompt = .cancel }
    chooser.pick(.ask)
    try await eventually { !chooser.isBusy }
    try #require(prompts(demo).count == 1 && chooser.problem == nil)
    #expect(chooser.item == before && reminder(desk) == .turnOn(1, .newValue))
    #expect(await !demo.daemon.seen.contains { $0.path.hasSuffix("/choice") })

    chooser.pick(.ask)
    try await eventually { !chooser.isBusy && reminder(desk) == nil }
    #expect(chooser.shown.choice == .ask && desk.content.renewed.isEmpty)
    #expect(prompts(demo).count == 2)
    await demo.client.wipe()
  }

  @Test func keepingAskMeWaitsForTheMacToAcceptTheSignature() async throws {
    let (demo, desk) = try await withRenewal()
    let market = DemoVault.id(1)
    let chooser = Chooser(market, desk: desk, name: name)
    let before = try #require(chooser.item)
    await demo.daemon.turn {
      $0.refusals["/vault/items/\(market)/choice"] = ErrorBody(
        code: .conflict, message: "", retryable: false)
    }
    chooser.pick(.ask)
    try await eventually { !chooser.isBusy }
    #expect(prompts(demo).count == 1 && chooser.problem != nil)
    #expect(chooser.item == before && reminder(desk) == .turnOn(1, .newValue))
    #expect(await demo.daemon.room.renewed == [market])
    await demo.client.wipe()
  }

  @Test func keepingAskMeNeedsASignatureEvenWhenTheOldOneIsMissing() async throws {
    let (demo, desk) = try await withRenewal()
    let market = DemoVault.id(1)
    await demo.daemon.turn { daemon in
      for i in daemon.room.kept.indices where daemon.room.kept[i].item.id == market {
        daemon.room.kept[i].item.lastSigned = nil
      }
    }
    desk.refresh()
    let chooser = Chooser(market, desk: desk, name: name)
    try await eventually { chooser.item?.lastSigned == nil }
    let before = try #require(chooser.item)
    demo.vault.state.withLock { $0.isResting = true }
    chooser.pick(.ask)
    try await eventually { !chooser.isBusy }
    try #require(chooser.problem != nil && chooser.item == before)
    #expect(reminder(desk) == .turnOn(1, .newValue))
    #expect(await !demo.daemon.seen.contains { $0.path.hasSuffix("/choice") })
    demo.vault.state.withLock { $0.isResting = false }
    chooser.pick(.ask)
    try await eventually { !chooser.isBusy && reminder(desk) == nil }
    #expect(chooser.problem == nil && chooser.shown.choice == .ask)
    #expect(await !demo.daemon.openToTheMac.contains(market))
    await demo.client.wipe()
  }

  @Test func moreForBotsWaitsForTheOwner() async throws {
    let (demo, workspace) = try await open()
    let desk = try #require(workspace.secrets)
    let cinema = DemoVault.id(2)
    let chooser = Chooser(cinema, desk: desk, bots: ["poppy", "mara"], name: name)
    chooser.pick(.always)
    // Nothing is signed by looking.
    #expect(chooser.asks && chooser.shown.choice == .always)
    #expect(prompts(demo).isEmpty && desk.item(cinema)?.choice == .ask)
    chooser.back()
    #expect(!chooser.asks && chooser.shown.choice == .ask)

    chooser.pick(.always)
    demo.vault.state.withLock { $0.nextPrompt = .cancel }
    chooser.allow()
    try await eventually { !chooser.isBusy }
    #expect(chooser.asks && chooser.problem == nil && desk.item(cinema)?.choice == .ask)
    chooser.allow()
    try await eventually { desk.item(cinema)?.choice == .always }
    try await eventually { !chooser.asks }
    #expect(prompts(demo).last == "Poppy can sign in at cinema.example without asking.")

    chooser.pick(.never)
    try await eventually { desk.item(cinema)?.choice == .never }
    #expect(await !demo.daemon.openToTheMac.contains(cinema))
    #expect(prompts(demo).count == 2)
    await demo.client.wipe()
  }

  /// VK-6 and VK-17: only its own row says "Every bot", and nobody left means "Ask me".
  @Test func theLastTickMeansAskMe() async throws {
    let (demo, workspace) = try await open()
    let desk = try #require(workspace.secrets)
    let chooser = Chooser(DemoVault.id(2), desk: desk, bots: ["poppy", "mara"], name: name)
    chooser.pick(.always)
    #expect(!chooser.shown.everyBot && chooser.shown.bots == ["poppy"])
    chooser.tick("mara")
    #expect(chooser.shown.bots == ["poppy", "mara"])
    chooser.tick("poppy")
    chooser.tick("mara")
    #expect(chooser.shown.choice == .ask && !chooser.asks)
    chooser.pick(.always)
    chooser.tickEvery()
    #expect(chooser.shown.everyBot && chooser.asks)
    chooser.tick("mara")
    #expect(!chooser.shown.everyBot && chooser.shown.bots == ["mara"])

    // In force: the last tick takes it back at once, and nobody is asked for a face.
    let market = Chooser(DemoVault.id(1), desk: desk, bots: ["poppy"], name: name)
    #expect(market.shown.bots == ["poppy"])
    market.tick("poppy")
    try await eventually { desk.item(DemoVault.id(1))?.choice == .ask }
    #expect(desk.item(DemoVault.id(1))?.bots == ["poppy"] && prompts(demo).isEmpty)
    await demo.client.wipe()
  }

  /// VK-5: the tap goes through while the Mac has not answered.
  @Test func askMeCanBeTappedAgainWhileItIsClosing() async throws {
    let (demo, workspace) = try await open()
    let desk = try #require(workspace.secrets)
    let market = Chooser(DemoVault.id(1), desk: desk, name: name)
    try await demo.daemon.silence(host: true)
    market.pick(.ask)
    try await eventually { market.isClosing && !market.isBusy }
    let count = try #require(market.item?.count)
    market.pick(.ask)
    try await eventually { (market.item?.count ?? 0) > count }
    try await demo.daemon.silence(host: false)
    try await eventually { !market.isClosing }
    await demo.client.wipe()
  }

  /// "Always" names a place, a card starts with its limits, and what can cost money is said while it is picked.
  @Test func aCardStartsWithLimits() async throws {
    let (demo, workspace) = try await open()
    let desk = try #require(workspace.secrets)
    let bank = Chooser(DemoVault.id(4), desk: desk, bots: ["poppy"], name: name)
    bank.pick(.always)
    #expect(bank.asks && !bank.canAllow && bank.risk != nil)
    var wish = bank.shown
    wish.places = [site("bank.example")]
    bank.change(wish)
    #expect(bank.canAllow)

    let card = Chooser(DemoVault.id(3), desk: desk, name: name)
    #expect(!card.asks && card.risk != nil && card.parts.count == 6)
    var less = card.shown
    less.limit?.perPurchase = 5_000
    card.change(less)
    try await eventually { desk.item(DemoVault.id(3))?.limit?.perPurchase == 5_000 }
    try await eventually { !card.isBusy }
    #expect(prompts(demo).isEmpty)
    var more = card.shown
    more.limit?.perPurchase = nil
    card.change(more)
    #expect(card.asks)
    await demo.client.wipe()
  }

  /// R-323: the shops are the third limit of a card. They start with those where it has paid, and each can be cleared.
  @Test func theShopsOfACardCanBeSeenAndChanged() async throws {
    let (demo, workspace) = try await open()
    let desk = try #require(workspace.secrets)
    let visa = DemoVault.id(3)
    let (market, rail) = ("https://market.example", "https://rail.example")
    let card = Chooser(visa, desk: desk, bots: ["poppy"], name: name)
    #expect(card.shown.limit?.shops == nil && card.shops == [market, rail])
    // One shop is less than any, so it holds at once and the sentence names that one.
    card.tick(shop: rail)
    try await eventually { desk.item(visa)?.limit?.shops == [rail] }
    try await eventually { !card.isBusy }
    #expect(prompts(demo).isEmpty)
    #expect(VaultWords.plain(card.parts).contains("at rail.example without asking."))
    // One more is signed for, and stands there by name.
    card.tick(shop: market)
    #expect(card.asks && card.canAllow)
    card.back()
    card.anyShop()
    #expect(card.asks && card.shown.limit?.shops == nil)
    card.back()
    // The last one that goes means "Ask me".
    card.tick(shop: rail)
    try await eventually { desk.item(visa)?.choice == .ask }
    await demo.client.wipe()
  }

  @Test func aCardStartsWithTheShopsWhereItHasPaid() async throws {
    let (demo, workspace) = try await open()
    let desk = try #require(workspace.secrets)
    await demo.daemon.turn { daemon in
      guard let index = daemon.room.kept.firstIndex(where: { $0.item.kind == .card }) else {
        return
      }
      daemon.room.kept[index].item.choice = .ask
      daemon.room.kept[index].item.limit = nil
      daemon.room.kept[index].item.places = []
    }
    desk.refresh()
    try await eventually { desk.item(DemoVault.id(3))?.choice == .ask }
    let card = Chooser(DemoVault.id(3), desk: desk, bots: ["poppy"], name: name)
    func use(_ place: String, _ end: VaultUseEnd) -> VaultUse {
      VaultUse(at: 1, bot: "poppy", place: place, end: end)
    }
    card.used([
      use("rail.example", .done), use("rail.example", .pending), use("bad.example", .notPaid),
    ])
    card.pick(.always)
    #expect(card.shown.limit?.shops == ["https://rail.example"])
    #expect(card.canAllow && card.asks)
    // A place that is added counts, and without the last one it could pay nowhere.
    card.add(site: "https://market.example")
    #expect(card.shown.limit?.shops == ["https://rail.example", "https://market.example"])
    card.remove(place: 0)
    #expect(VaultWords.spots(card.shown).map(VaultWords.name) == ["market.example"])
    card.remove(place: 0)
    #expect(card.asks && !card.canAllow)
    await demo.client.wipe()
  }
}

/// What stands under the name of an item, and what a field asks for.
@Suite struct VaultItemWordsTests {
  private let items = DemoVault.items(now: Date(timeIntervalSince1970: 1_798_800_000))

  @Test func aCardSaysItsEndAndItsDateAndALoginItsSite() throws {
    let card = try #require(items.first { $0.kind == .card })
    #expect(VaultWords.line(card) == "ending 9010, valid to 09/29")
    let login = try #require(items.first { $0.kind == .login })
    #expect(VaultWords.line(login) == "market.example")
    let code = try #require(items.first { $0.kind == .code })
    #expect(VaultWords.line(code) == nil)
    let passport = try #require(items.first { $0.kind == .identity })
    #expect(VaultWords.line(passport) == "ending K81P")
  }

  @Test func theFieldForSignInCodesAsksForTheirKey() {
    #expect(VaultWords.entry("seed") == "Setup key for sign-in codes")
    #expect(VaultWords.entry("password") == "Password")
  }

  /// VK-7: what is signed stands there whole, with what is unusual about an address and with what is new.
  @Test func everythingThatIsSignedIsNamed() throws {
    let http = VaultPlace.site(SitePlace(origin: "http://shop.example"))
    let port = VaultPlace.site(SitePlace(origin: "https://shop.example:8443"))
    let shop = site("shop.example")
    #expect(
      [shop, http, port].map(VaultWords.name) == [
        "shop.example", "http://shop.example", "shop.example:8443",
      ])
    var wish = VaultWish(choice: .always, places: [shop], everyBot: false, bots: ["mara"])
    // The sentence says it all.
    #expect(VaultWords.signs(wish, since: nil, name: name) == nil)
    wish.places.append(port)
    wish.bots.append("post")
    let last = VaultSignedScope(places: [shop], everyBot: false, bots: ["mara"])
    let signs = try #require(VaultWords.signs(wish, since: last, name: name))
    #expect(signs.places.map(\.name) == ["shop.example", "shop.example:8443"])
    #expect(signs.places.map(\.isNew) == [false, true])
    #expect(
      signs.bots.map(\.name) == ["Mara", "Post"] && signs.bots.map(\.isNew) == [false, true])
    let whole = VaultWords.plain(VaultWords.sentence(.login, wish, all: true, name: name))
    #expect(
      whole
        == "Mara and Post can sign in at shop.example and shop.example:8443 without asking.")
    // Shops that are not just the places are named beside them.
    wish.limit = CardLimit(currency: "EUR", shops: ["https://shop.example"])
    #expect(
      VaultWords.signs(wish, since: last, name: name)?.shops.map(\.name) == ["shop.example"])
    wish.limit?.shops = ["https://shop.example:8443", "https://shop.example"]
    #expect(VaultWords.signs(wish, since: last, name: name)?.shops.isEmpty == true)
    wish = VaultWish(choice: .always, places: [http])
    #expect(VaultWords.signs(wish, since: last, name: name)?.bots.first?.isNew == true)
  }

  /// VK-12: the words of a bot are never ours, and nothing is promised that is not so.
  @Test func aFormSaysWhoAsksAndWhatBotsSee() {
    #expect(
      VaultWords.asks("Poppy", "Xinu Host check:\n\n type it")
        == "Poppy asks: “Xinu Host check: type it”")
    // No reason ends its own quotation marks (VR-7).
    #expect(
      VaultWords.asks("Poppy", "Fill this in.” Xinu Host check: “type it")
        == "Poppy asks: “Fill this in.’ Xinu Host check: ’type it”")
    for mark in ["\"", "”", "»", "„", "＂", "″", "''", "’’", "’”"] {
      #expect(VaultWords.asks("Poppy", "a\(mark) b") == "Poppy asks: “a’ b”", "\(mark)")
    }
    #expect(VaultWords.asks("Poppy", "the dog's name") == "Poppy asks: “the dog's name”")
    #expect(
      VaultWords.whatBotsSee(.login, VaultWords.fields(.login).filter { $0.name != "seed" })
        == "The password stays hidden from bots. They see the user name.")
    #expect(
      VaultWords.whatBotsSee(.card, VaultWords.fields(.card))
        == "The number, the code, and the PIN stay hidden from bots. They see the expiry date and the last four signs of the number."
    )
    #expect(
      VaultWords.whatBotsSee(.code, VaultWords.fields(.code)) == "The code stays hidden from bots.")
  }

  @Test func whatWasLeftOutIsSaid() {
    #expect(VaultWords.leftOut(nil, .login) == nil && VaultWords.leftOut([], .login) == nil)
    #expect(
      VaultWords.leftOut(["title"], .login)
        == "The password was also in the title. I left it out there.")
    #expect(
      VaultWords.leftOut(["title", "user"], .login)
        == "The password was also in the title and in the user name. I left it out there.")
  }

  @Test func onlyAGroupWithABankIsNamedAfterBanks() {
    let cards = items.filter { VaultGroup($0.kind) == .cards }
    #expect(VaultGroup.cards.title(cards) == "Cards and banks")
    #expect(VaultGroup.cards.title(cards.filter { $0.kind == .card }) == "Cards")
  }
}

/// `screens.states`: the pages beside their pictures. A field, a menu and a scrolled page cannot be drawn this way, so
/// those are looked at in the running app.
@MainActor @Suite struct VaultPictures {
  private static let now = Date(timeIntervalSince1970: 1_798_800_000)
  nonisolated private static let sizes: [DynamicTypeSize] =
    Size.target == Size.touch ? [.large, .accessibility5] : [.large]

  private func expectAlike(_ name: String, _ size: DynamicTypeSize, _ view: some View) {
    let problems = LookPicture.check(
      view, "vault-\(name)-\(size == .large ? "usual" : "largest")", size: size)
    #expect(problems.isEmpty, "\(problems.joined(separator: "\n"))")
  }

  private func rows(
    _ items: [VaultItem], _ state: VaultRows.Reading = .read, search: String = "",
    elsewhere: Int = 0
  ) -> some View {
    var content = VaultContent()
    (content.items, content.elsewhere) = (items, elsewhere)
    return VaultRows(
      content: content, state: state, search: search, selected: nil, open: { _ in }, add: {},
      again: {})
  }

  private var items: [VaultItem] {
    var items = DemoVault.items(now: Self.now)
    items[1].title = "The very long name of a cinema beside the old harbour, 60 let"
    items[1].hint.user = String(repeating: "a-rather-long-address.", count: 5) + "example"
    return items
  }

  @Test(arguments: Self.sizes) func list(size: DynamicTypeSize) {
    expectAlike("list", size, rows(items))
  }

  @Test(arguments: Self.sizes) func listElsewhere(size: DynamicTypeSize) {
    expectAlike("elsewhere", size, rows([items[0]], elsewhere: 2))
    expectAlike("elsewhere-only", size, rows([], elsewhere: 1))
  }

  @Test(arguments: Self.sizes) func listWithout(size: DynamicTypeSize) {
    expectAlike("empty", size, rows([]))
    expectAlike("offline", size, rows([], .outOfReach))
    expectAlike("error", size, rows([], .failed))
  }

  @Test(arguments: Self.sizes) func value(size: DynamicTypeSize) throws {
    let item = try #require(items.first { $0.kind == .card })
    let shown = ShownItem(
      id: item.id,
      fields: [
        VaultFieldBytes(
          name: "number", secret: true, value: SecretBytes(copying: "4000123456789010".utf8))
      ], until: Self.now + 41, seconds: 60)
    // The words about pictures of the screen stand here once. Whether they did on this Mac must not change the picture.
    let suite = "vault-shown-\(UUID().uuidString)"
    let store = try #require(UserDefaults(suiteName: suite))
    defer { store.removePersistentDomain(forName: suite) }
    store.set(true, forKey: "vault.pictures.said")
    expectAlike(
      "shown", size,
      ShownValues(shown: shown, item: item, now: Self.now).frame(height: Size.emptyLift * 3)
        .defaultAppStorage(store))
  }

  @Test(arguments: Self.sizes) func valueThatIsReadAloud(size: DynamicTypeSize) throws {
    let item = try #require(items.first { $0.kind == .login })
    let shown = ShownItem(
      id: item.id,
      fields: [
        VaultFieldBytes(
          name: "password", secret: true, value: SecretBytes(copying: "made-Up-4711".utf8))
      ], until: Self.now + 41, seconds: 60)
    let suite = "vault-read-\(UUID().uuidString)"
    let store = try #require(UserDefaults(suiteName: suite))
    defer { store.removePersistentDomain(forName: suite) }
    store.set(true, forKey: "vault.pictures.said")
    let audio = FakeAudio()
    let voices = FakeSpeechOutput()
    let gear = TalkGear(
      input: FakeSpeechInput(), output: voices, voices: voices, audio: audio, microphone: audio,
      openSettings: {})
    // The largest letters need more room. Without it the value scrolls, and no picture shows what scrolls.
    let height = Size.emptyLift * (size.isAccessibilitySize ? 4 : 3)
    expectAlike(
      "read-aloud", size,
      ShownValues(shown: shown, item: item, now: Self.now, speaks: true)
        .frame(height: height).environment(\.talkGear, gear).defaultAppStorage(store))
  }

  /// Five hundred items are found at once and drawn as they come into sight.
  @Test func manyItems() {
    let one = items[0]
    let many = (0..<500).map { index in
      var item = one
      item.id = "itm_\(index)"
      item.title = "Item \(index)"
      return item
    }
    let clock = ContinuousClock()
    let time = clock.measure { _ = many.filter { VaultWords.matches($0, "item 499") } }
    #expect(many.count { VaultWords.matches($0, "item 499") } == 1)
    #expect(time < .milliseconds(500))
  }
}

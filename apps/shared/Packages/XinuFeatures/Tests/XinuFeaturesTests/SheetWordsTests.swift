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
    ("sheet", "create", "Make this table?", "Make table"),
    ("sheet", "edit", "Change this table?", "Change table"),
    ("sheet", "undo", "Take back this change?", "Take back"),
    ("doc", "create", "Make this document?", "Make document"),
    ("doc", "edit", "Change this document?", "Change document"),
    ("doc", "pdf", "Make this PDF?", "Make PDF"),
    ("mcp:notes:make a note", "call", "Use “make a note” of the add-on “notes”?", "Do this once"),
  ]) func aQuestionAndItsPill(tool: String, operation: String, question: String, pill: String) {
    let content = samples.action(tool: tool, operation: operation)
    #expect(ActionWords.question(content) == question)
    #expect(ActionWords.act(content) == pill)
  }

  /// The same words can have gone to somebody else, so each copy says to whom. The yes promises nothing: an account that
  /// was switched off since still stops the mail.
  @Test func anEarlierCopySaysToWhom() {
    let copy = EarlierCopy(
      id: "act_1", state: "unconfirmed", at: samples.at(minutes: -9), to: "mara@lind.example")
    let line = EarlierWords.line(copy, now: samples.now)
    #expect(line.hasSuffix(", to mara@lind.example"))
    var nobody = copy
    nobody.to = nil
    #expect(line.hasPrefix(EarlierWords.line(nobody, now: samples.now)))
    #expect(!EarlierWords.line(nobody, now: samples.now).contains("to"))
    let many = EarlierCopy(id: "act_2", state: "unconfirmed", at: copy.at, count: 7)
    #expect(EarlierWords.line(many, now: samples.now).hasPrefix("7 more up to "))
    #expect(!String(localized: EarlierWords.warning).contains("anyway"))
  }

  @Test func aPurchaseSaysItsSum() {
    let content = samples.action(
      tool: "buy", operation: "checkout",
      target: ["origin": .string("https://shop.example"), "total": .string("1,218.40 EUR")])
    #expect(ActionWords.question(content) == "Pay 1,218.40 EUR?")
    #expect(ActionWords.act(content) == "Pay 1,218.40 EUR")
    #expect(!ActionWords.fields(content).contains { $0.id == "total" })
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
    #expect(ActionWords.fields(content).contains { $0.id == "total" } == !total.isEmpty)
  }

  /// Only a purchase has its sum in the question. Whatever else is signed says a total among its facts.
  @Test func aTotalThatIsNoPurchaseIsShown() {
    let content = samples.action(
      tool: "mcp:shop:order", operation: "order", target: ["total": .string("1,218.40 EUR")])
    #expect(!ActionWords.question(content).contains("1,218.40"))
    #expect(ActionWords.fields(content).contains { $0.value == "1,218.40 EUR" })
  }

  @Test func thePillsOfTheHouse() {
    let removed = OwnerBody.houseRemove(
      OwnerHouseRemove(expiresAt: 0, epoch: 1, deviceId: "", nonce: ""))
    #expect(OwnerWords.act(removed) == "Remove the house")
    let harmless = OwnerBody.houseNoHeat(
      OwnerHouseNoHeat(
        expiresAt: 0, epoch: 1, deviceId: "", nonce: "", part: "", name: "Desk plug"))
    #expect(OwnerWords.title(harmless) == "Let Desk plug go on without your signature")
    #expect(OwnerWords.act(harmless) == "It doesn't heat anything")
  }

  /// What the owner lets happen without a signature from now on. Each sheet says who may do it, and what stays closed.
  @Test func thePillsOfWhatBotsMayOpen() {
    func choice(
      _ choice: OwnerHouseChoice.Choice?, _ min: Int? = nil, _ max: Int? = nil
    ) -> OwnerBody {
      .houseChoice(
        OwnerHouseChoice(
          expiresAt: 0, epoch: 1, deviceId: "", nonce: "", part: "", name: "Front door",
          choice: choice, min: min, max: max))
    }
    #expect(OwnerWords.title(choice(.always)) == "Let your bots work Front door")
    #expect(OwnerWords.act(choice(.always)) == "Allow")
    // An order of the owner counts, whatever the bot has read beside it (R-709).
    let always = OwnerWords.fields(choice(.always))
    #expect(!always.contains { $0.name == "Never" || $0.value.contains("cannot even ask") })
    #expect(
      always.first { $0.name == "Text from outside" }?.value.contains("takes nothing from yours")
        == true)
    #expect(OwnerWords.title(choice(.ask)) == "Let your bots ask to work Front door")
    #expect(OwnerWords.act(choice(.ask)) == "Let them ask")
    let wider = choice(nil, 160, 285)
    #expect(OwnerWords.title(wider) == "Let Front door be set between 16° and 28.5°")
    #expect(OwnerWords.act(wider) == "Allow")
    #expect(OwnerWords.fields(wider).contains { $0.name == "Beyond that" })
  }

  /// A yes for one connection says so (R-628, point 9).
  @Test func theSheetOfTheHomeNetwork() {
    let home = { (passing: Bool?) in
      OwnerBody.houseNetwork(
        OwnerHouseNetwork(
          expiresAt: 0, epoch: 1, deviceId: "", nonce: "", mark: "m", at: 0, passing: passing))
    }
    let long = { (body: OwnerBody) in
      OwnerWords.fields(body).first { $0.name == "How long" }?.value ?? ""
    }
    #expect(OwnerWords.title(home(nil)) == "The server Mac is at your home")
    #expect(OwnerWords.act(home(nil)) == "This is my home")
    #expect(long(home(nil)).hasPrefix("For good."))
    #expect(long(home(true)).hasPrefix("Until the connection breaks."))
  }

  /// The sheet for the picture says that the sound stays off, and both name the other people.
  @Test func thePillsOfACamera() {
    let picture = { (on: Bool) in
      OwnerBody.houseCamera(
        OwnerHouseCamera(
          expiresAt: 0, epoch: 1, deviceId: "", nonce: "", part: "", name: "Porch", on: on))
    }
    let sound = { (on: Bool) in
      OwnerBody.houseCameraSound(
        OwnerHouseCameraSound(
          expiresAt: 0, epoch: 1, deviceId: "", nonce: "", part: "", name: "Porch", on: on))
    }
    #expect(OwnerWords.title(picture(true)) == "Switch on the picture of Porch")
    #expect(OwnerWords.title(sound(false)) == "Switch off the sound of Porch")
    #expect(OwnerWords.act(sound(true)) == "Switch on")
    #expect(
      OwnerWords.fields(picture(true)).first { $0.name == "Sound" }?.value.hasPrefix("Stays off")
        == true)
    // One signature lets a bot take a picture too, so the sheet says so before it is signed.
    let bots = OwnerWords.fields(picture(true)).first { $0.name == "Your bots" }?.value
    #expect(
      bots?.contains("A model sees it") == true && bots?.contains("kept only if you say so") == true
    )
    for sheet in [picture(true), sound(true)] {
      let words = OwnerWords.fields(sheet).first { $0.name == "Other people" }?.value
      #expect(words?.hasPrefix("Other people may be seen and heard here.") == true)
    }
    #expect(!OwnerWords.fields(picture(false)).contains { $0.name == "Other people" })
  }

  /// The owner signs for one page, so its whole address stands there and not only the name of the site.
  @Test func thePillsOfASignIn() {
    let login = { (keep: Bool, host: String) in
      OwnerBody.siteFill(
        OwnerSiteFill(
          expiresAt: 0, epoch: 1, deviceId: "", nonce: "", account: "acc_1",
          address: "https://\(host)/sign-in?next=/", attempt: "", token: "", keep: keep))
    }
    let plain = "accounts.example"
    #expect(OwnerWords.title(login(false, plain)) == "Sign in to accounts.example")
    #expect(OwnerWords.act(login(false, plain)) == "Sign in")
    // The first letter is a Cyrillic one. It is never shown as the letter that it looks like.
    let alike = "xn--pple-43d.example"
    #expect(OwnerWords.title(login(false, alike)) == "Sign in to \(alike)")
    #expect(
      OwnerWords.fields(login(true, plain)).map(\.value) == [
        "accounts.example/sign-in?next=/", "In your vault, if the sign-in works",
      ])
    #expect(OwnerWords.fields(login(false, plain)).last?.value == "No")
  }

  @Test func thePillsOfARelay() {
    let relay = { (url: String?) in
      OwnerBody.linkRelay(
        OwnerLinkRelay(expiresAt: 0, epoch: 1, deviceId: "", nonce: "", url: url, billDay: 14))
    }
    let new = relay("https://relay.example/")
    #expect(OwnerWords.act(new) == "Use this relay")
    #expect(OwnerWords.fields(new).first?.value == "relay.example")
    #expect(OwnerWords.technical(new).map(\.value) == ["https://relay.example/"])
    let seen = OwnerWords.fields(new).first { $0.name == "What it learns" }?.value
    #expect(seen?.contains("internet addresses") == true && seen?.contains("No content") == true)
    #expect(OwnerWords.act(relay(nil)) == "Stop using it")
  }

  /// The owner signs for these numbers alone, and reads where they go and who never gets them (R-642).
  @Test func thePillsOfTheDailyNumbers() {
    let health = { (from: String?) in
      OwnerBody.healthKinds(
        OwnerHealthKinds(
          revision: 1, expiresAt: 0, epoch: 1, deviceId: "", nonce: "", kinds: [.steps, .pulse],
          from: from))
    }
    #expect(OwnerWords.act(health(nil)) == "Read them")
    let fields = OwnerWords.fields(health(nil))
    #expect(fields.first?.value == "Steps, Resting pulse")
    #expect(fields.last?.value.contains("No model in a cloud") == true)
    #expect(!fields.contains { $0.name == "Older days too" })
    let older = OwnerWords.fields(health("2027-01-19")).first { $0.name == "Older days too" }
    #expect(older?.value.contains("19") == true && older?.value.contains("2027-01") == false)
  }

  @Test func thePillsOfDeletingTheDailyNumbers() {
    let purge = OwnerBody.purge(
      OwnerPurge(
        expiresAt: 0, epoch: 1, deviceId: "", nonce: "", refs: [HealthDaysWords.all]))
    #expect(OwnerWords.title(purge) == "Delete the numbers from Apple Health")
    #expect(OwnerWords.fields(purge).contains { $0.value.contains("Apple Health on your iPhone") })
    #expect(OwnerWords.isForGood(purge))
  }

  @Test func thePillsOfAPlace() {
    let place = OwnerBody.ownerPlace(OwnerPlace(expiresAt: 0, epoch: 1, deviceId: "", nonce: ""))
    #expect(OwnerWords.title(place) == "Let this phone say roughly where you are")
    #expect(OwnerWords.act(place) == "Allow")
    #expect(
      OwnerWords.fields(place).first?.value
        == "When I ask about something near me, my phone may say roughly where I am")
  }

  @Test func thePageOfThePlaceSaysWhoSaysNo() {
    #expect(NearMeWords(isOn: false, isRefused: false).card == "Off")
    #expect(NearMeWords(isOn: true, isRefused: false).state == .on)
    // The no of the phone counts more than the yes of the owner, and the page leads to its settings.
    #expect(NearMeWords(isOn: true, isRefused: true).state == .refused)
    #expect(NearMeWords(isOn: false, isRefused: true).title == "Location is off for Xinu Bot")
    #expect(NearMeWords(isOn: true, isRefused: false, isTooOld: true).state == .tooOld)
  }

  @Test func thePillsOfAPlanThatWorkMayUse() {
    let leave = { (work: PlanLeaveWork, turns: Int) in
      OwnerBody.planLeave(
        OwnerPlanLeave(
          expiresAt: 0, epoch: 1, deviceId: "", nonce: "", account: "acc_1", work: work,
          turnsPerDay: turns))
    }
    let all = leave(.all(PlanLeaveAll()), 20)
    #expect(
      OwnerWords.title(all, of: "Claude plan") == "Let work in the background use Claude plan")
    #expect(OwnerWords.act(all) == "Allow 20 times a day")
    #expect(
      OwnerWords.fields(all).map(\.name) == ["What may use it", "Each day", "After that", "Until"])
    #expect(OwnerWords.technical(all).map(\.value) == ["acc_1"])
    let one = leave(.automation(PlanLeaveRoutine(bot: "mara", slug: "morning-brief")), 1)
    #expect(OwnerWords.title(one, of: "Claude plan") == "Let “Morning brief” use Claude plan")
    #expect(OwnerWords.act(one) == "Allow once a day")
    #expect(OwnerWords.fields(one).first?.value == "Only the routine “Morning brief”")
    #expect(OwnerWords.technical(one).map(\.value) == ["acc_1", "morning-brief"])
  }

  @Test func thePillsOfAnExport() {
    let export = { (recovery: String?) in
      OwnerBody.export(
        OwnerExport(
          expiresAt: 0, epoch: 1, deviceId: "", nonce: "", space: "work",
          recipients: SignedExportLocks(key: "age1a", recovery: recovery)))
    }
    #expect(OwnerWords.title(export("age1b")) == "Export all of Work")
    #expect(OwnerWords.act(export("age1b")) == "Export")
    let opens = { (recovery: String?) in
      OwnerWords.fields(export(recovery)).first { $0.name == "Opens with" }?.value
    }
    #expect(opens("age1b")?.contains("or your recovery key") == true)
    #expect(opens(nil)?.contains("no other") == true)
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

  @Test func aMessageToManyIsOneYesAndNamesEverybody() {
    let all = (1...12).map { "person\($0)@one.example" }
    let target: JSONObject = [
      "to": .array(all.map(JSONValue.string)), "cc": .array([.string("copy@one.example")]),
      "subject": .string("Lunch"),
    ]
    #expect(ActionWords.people(target, in: "to") == all)
    #expect(ActionWords.people(target, in: "subject").isEmpty)
    #expect(ActionWords.oneYes(target) == "One yes sends it to all 13 of them.")
    #expect(ActionWords.oneYes(["to": .array([.string("a@one.example")])]) == nil)
    let few = FirstOfMany.lines(all, isWhole: false)
    #expect(few.hasPrefix("12 people\nperson1@") && !few.contains("person7@"))
    let whole = FirstOfMany.lines(all, isWhole: true)
    #expect(all.allSatisfy(whole.contains))
    #expect(!FirstOfMany.isLong(Array(all.prefix(6))) && FirstOfMany.isLong(all))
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

  /// The sender chose the name of the list, so the lines that are read first say where the request goes (R-632).
  @Test func aMailingListIsNamedByWhereTheRequestGoes() throws {
    let target: JSONObject = [
      "account": .string("acc_1"), "threadId": .string("t1"), "messageId": .string("m1"),
      "sender": .string("news@example.com"), "listName": .string("Your bank"),
      "host": .string("leave.other.example"), "addressDigest": .string("ab12"),
    ]
    let content = samples.action(tool: "mail", operation: "leave_list", target: target)
    #expect(ActionWords.question(content) == "Leave this mailing list?")
    #expect(ActionWords.act(content) == "Ask to leave")
    let place = try #require(ActionWords.place(target))
    #expect(place.words == "leave.other.example" && place.key == "host")
    #expect(ActionWords.prompt(content) == "Leave a mailing list: leave.other.example")
    let shown = ActionWords.fields(target)
    #expect(shown.first { $0.id == "listName" }?.name == "The list calls itself")
    #expect(shown.first { $0.id == "sender" }?.name == "Its mail came from")
    #expect(StrangeAddress.all(in: content, payload: nil).isEmpty)
    let fake = "news@p\u{0430}ypal.example"
    let strange = target.merging(["sender": .string(fake)]) { $1 }
    let act = samples.action(tool: "mail", operation: "leave_list", target: strange)
    #expect(StrangeAddress.all(in: act, payload: nil).map(\.address) == [fake])
  }

  /// Whoever wrote its configuration chose the id. The owner knows it by another name, its host and its account.
  @Test func aConnectorIsNamedByTheOwnersWordForIt() throws {
    let target: JSONObject = [
      "account": .string("acc_1"), "server": .string("notion"), "tool": .string("make_page"),
      "toolDigest": .string("ab12"), "label": .string("Studio wiki"),
      "host": .string("wiki.example.com"), "signedInAs": .string("sam@example.com"),
    ]
    let content = samples.action(tool: "mcp:notion:make_page", operation: "call", target: target)
    #expect(ActionWords.question(content) == "Use “make_page” of “Studio wiki”?")
    let place = try #require(ActionWords.place(target))
    #expect(place.words == "wiki.example.com" && place.key == "host")
    #expect(ActionWords.account(target) == nil)
    #expect(StrangeAddress.all(in: content, payload: nil).isEmpty)
    let shown = ActionWords.fields(target)
    #expect(shown.prefix(3).map(\.name) == ["Service", "Address", "Signed in as"])
    #expect(Set(shown.map(\.id)) == Set(target.keys), "nothing that is signed is left out")

    var makes = samples.grant(content, .account(AccountSubject(account: "acc_1")))
    makes.toolDigest = "ab12"
    let ends = GrantWords.fields(makes, target: target, bot: nil, now: Date(), saysCovers: false)
    #expect(ends.first { $0.id == "Changes" }?.value.contains("ends as soon as") == true)

    // "Always" on a reading is about telling the server, and names it and not one of its tools (rule 22).
    var tells = samples.grant(content, .account(AccountSubject(account: "acc_1")))
    tells.tool = "mcp:notion"
    tells.operation = "disclose"
    let who = "“Studio wiki” (wiki.example.com, signed in as sam@example.com)"
    #expect(
      GrantWords.question(content, tells) == "Always let it send what it has read to \(who)?")
    #expect(GrantWords.what(tells, target: target) == "Send what it has read to \(who)")
    #expect(GrantWords.what(tells) == "Send what it has read to the add-on “notion”")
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

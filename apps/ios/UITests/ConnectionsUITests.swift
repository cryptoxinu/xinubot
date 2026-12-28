import XCTest

/// The page "Connections" with a finger, on the whole app and an invented daemon. Each test keeps a picture of what
/// the owner sees at that step.
final class ConnectionsUITests: DemoCase {
  private var look = "light"

  private func shot(_ name: String) { picture("\(look)-connections-\(name)") }

  private func begin(_ more: [String: String] = [:], scene: String = "connections") {
    if look == "largest" { app.launchArguments = Self.largestText }
    start(
      "scene.\(scene)",
      ["XINU_FACTS": "0", "XINU_DARK": look == "dark" ? "1" : "0"].merging(more) { $1 })
    // The rows come after the page. A swipe before that goes over a page without them.
    if more["XINU_OPEN"] == "connections" { see("connections.search") }
  }

  /// What the owner needs to connect one more account: the service, the space, and the page of the service.
  private func connects() {
    begin(["XINU_OPEN": "connections"])
    see("connection.acc_firm")
    shot("page")
    reach("service.google")
    comesToRest("connect.personal")
    shot("google")
    tap("connect.personal")
    comesToRest("connection.done")
    shot("connected")
    tap("connection.done")
    isGone("connection.sheet")
  }

  /// A list may begin below the edge of the screen.
  func testConnectsInTwoTapsLight() { connects() }
  func testConnectsInTwoTapsDark() {
    look = "dark"
    connects()
  }
  func testConnectsInTwoTapsLargest() {
    look = "largest"
    connects()
  }

  /// What bots may do in each conversation: one is changed, and what comes next is the sheet that signs.
  private func choosesConversations() {
    begin(["XINU_OPEN": "connections"], scene: "connections_chat")
    reach("connection.acc_chat")
    comesToRest("connection.conversations")
    tap("connection.conversations")
    comesToRest("conversation.C2")
    shot("conversations")
    reach("conversation.C1")
    app.buttons["Closed"].tap()
    comesToRest("conversations.sign")
    shot("conversations-changed")
    reach("conversations.sign")
    isGone("connection.sheet")
  }
  func testChoosesConversationsLight() { choosesConversations() }
  func testChoosesConversationsDark() {
    look = "dark"
    choosesConversations()
  }
  func testChoosesConversationsLargest() {
    look = "largest"
    choosesConversations()
  }

  /// The card in the talk says that a sign-in was lost, and one tap on it repairs it.
  func testALostSignInIsRepairedFromItsCard() {
    begin()
    open("poppy")
    see("action.sign_in")
    shot("card")
    tap("action.sign_in")
    comesToRest("connection.done")
    shot("repaired")
    tap("connection.done")
    isGone("connection.sheet")
  }

  /// A bot offers a service that the owner has named: the card, the space, and it is connected.
  func testAnOfferInTheTalkIsConnectedInTwoTaps() {
    begin(scene: "connections_offer")
    open("poppy")
    see("action.open")
    shot("offer")
    tap("action.open")
    comesToRest("connect.work")
    shot("offer-sheet")
    tap("connect.work")
    comesToRest("connection.done")
    shot("offer-connected")
    tap("connection.done")
    isGone("connection.sheet")
  }

  /// The same card whole, as its notice opens it: what it leads to comes at the first tap.
  func testTheWholeCardGivesWayToWhatItOpens() {
    begin(["XINU_OPEN": "card.poppy"], scene: "connections_offer")
    comesToRest("card.done")
    tap("action.open")
    comesToRest("connect.work")
    isGone("card.done")
  }

  func testPausesAndRemoves() {
    begin(["XINU_OPEN": "connections"])
    tap("connection.acc_home")
    comesToRest("connection.pause")
    shot("detail")
    tap("connection.pause")
    comesToRest("connection.resume")
    shot("paused")
    reach("connection.remove")
    comesToRest("connection.remove_now")
    shot("remove")
    tap("connection.remove_now")
    comesToRest("connection.forget")
    shot("removed")
    tap("connection.forget")
    // The signature comes on a sheet of its own.
    isGone("connection.sheet")
    comesToRest("signing.approve")
    shot("forget")
  }

  func testWhereToFindWhatWasLeftIsSaidWhenAsked() {
    begin(["XINU_OPEN": "connections"], scene: "connections_left")
    tap("connection.acc_home")
    comesToRest("connection.note_ask")
    shot("left")
    tap("connection.note_ask")
    comesToRest("connection.note_where")
    shot("left-where")
  }

  func testAKeyAndASetUp() {
    begin(["XINU_OPEN": "connections"])
    reach("service.lists")
    comesToRest("connect.personal")
    shot("lists")
    tap("connect.personal")
    comesToRest("key.paste")
    shot("key")
    pullDown("connection.sheet")
    reach("service.microsoft")
    comesToRest("connect.personal")
    shot("microsoft")
    tap("connect.personal")
    comesToRest("guide.open")
    shot("guide")
  }

  /// A server that no list has: its address, what it is, and then what each of its tools may do.
  private func addsAServer() {
    begin(["XINU_OPEN": "connections"])
    reach("service.mcp.address")
    comesToRest("address.words")
    tap("address.words")
    app.typeText("mcp.garden.example/mcp")
    shot("address")
    reach("address.personal")
    comesToRest("signing.sheet")
    shot("server")
  }

  func testAddsAServerByItsAddress() { addsAServer() }
  func testAddsAServerByItsAddressLargest() {
    look = "largest"
    addsAServer()
  }

  private func search(_ words: String) {
    let field = "connections.search"
    for _ in 0..<12 where !(element(field).exists && element(field).isHittable) { app.swipeUp() }
    tap(field)
    app.typeText(words)
  }

  /// The owner reads what was found while they type.
  private func isAboveTheKeyboard(_ id: String) {
    see(id)
    let keys = app.keyboards.firstMatch
    XCTAssertTrue(keys.waitForExistence(timeout: 5), "no keyboard is there")
    for _ in 0..<50 where element(id).frame.maxY > keys.frame.minY {
      Thread.sleep(forTimeInterval: 0.1)
    }
    XCTAssertLessThanOrEqual(
      element(id).frame.maxY, keys.frame.minY, "\(id) is under the keyboard")
  }

  /// One that lets nobody in is found by another of its names, and says why.
  private func looksForAService() {
    begin(["XINU_OPEN": "connections"])
    search("tresor")
    see("service.mcp.harbour_bank")
    shot("search")
    tap("service.mcp.harbour_bank")
    comesToRest("connection.ok")
    shot("closed")
    tap("connection.ok")
    isGone("connection.sheet")
  }
  func testFindsAServiceThatIsClosedLight() { looksForAService() }
  func testFindsAServiceThatIsClosedDark() {
    look = "dark"
    looksForAService()
  }
  func testFindsAServiceThatIsClosedLargest() {
    look = "largest"
    looksForAService()
  }

  /// What no list has is added by its address.
  func testAServiceThatIsNotInTheList() {
    begin(["XINU_OPEN": "connections"])
    search("harbour cat")
    isAboveTheKeyboard("connections.not_found")
    isAboveTheKeyboard("service.mcp.address")
    shot("not-in-the-list")
    tap("service.mcp.address")
    comesToRest("address.words")
  }

  func testAnOldEntryIsLookedAtToolByTool() {
    begin(["XINU_OPEN": "connections"], scene: "connections_old")
    tap("repair.acc_tasks")
    comesToRest("tools.sign")
    shot("old-tools")
  }

  /// The old and the new words of a tool that changed stand below each other, before and on the sheet that signs.
  func testLooksAtAToolThatChanged() {
    begin(["XINU_OPEN": "connections"])
    tap("repair.acc_tasks")
    comesToRest("tools.sign")
    shot("tools")
    tap("tools.sign")
    comesToRest("signing.sheet")
    shot("signing-tools")
  }

  /// A bot of the owner's own at Telegram, from the list to the end: one signature, and the sheet comes back by itself.
  private func setsUpTelegram() {
    begin(["XINU_OPEN": "connections"], scene: "connections_telegram_new")
    reach("service.telegram")
    comesToRest("connect.personal")
    shot("telegram")
    reach("connect.personal")
    comesToRest("guide.open")
    shot("telegram-botfather")
    for step in ["guide.open", "guide.copy", "guide.copy"] {
      comesToRest(step)
      reach(step)
      comesToRest("guide.done")
      reach("guide.done")
      isGone("guide.done")
    }
    comesToRest("entry.token")
    shot("telegram-token")
    tap("entry.token")
    app.typeText("an-invented-token\n")
    comesToRest("guide.sign")
    shot("telegram-allow")
    reach("guide.sign")
    comesToRest("signing.sheet")
    shot("telegram-signing")
    approve()
    comesToRest("guide.open")
    shot("telegram-start")
    reach("guide.open")
    comesToRest("guide.done")
    reach("guide.done")
    seeText("That was Sam Rivera.")
    comesToRest("guide.open")
    shot("telegram-chats")
    reach("guide.open")
    comesToRest("guide.done")
    reach("guide.done")
    comesToRest("connection.done")
    shot("telegram-connected")
    tap("connection.done")
    isGone("connection.sheet")
  }
  func testSetsUpTelegramLight() { setsUpTelegram() }
  func testSetsUpTelegramDark() {
    look = "dark"
    setsUpTelegram()
  }
  func testSetsUpTelegramLargest() {
    look = "largest"
    setsUpTelegram()
  }

  /// The chats that are kept, and what forgetting one of them shows before anything is signed.
  private func forgetsAChat() {
    begin(["XINU_OPEN": "connections"], scene: "connections_telegram")
    tap("connection.acc_telegram")
    comesToRest("chat.menu.tgc:0")
    shot("telegram-detail")
    reach("chat.menu.tgc:0")
    app.buttons["Forget this chat"].firstMatch.tap()
    isGone("connection.sheet")
  }
  func testForgetsATelegramChatLight() { forgetsAChat() }
  func testForgetsATelegramChatDark() {
    look = "dark"
    forgetsAChat()
  }
  func testForgetsATelegramChatLargest() {
    look = "largest"
    forgetsAChat()
  }

  /// The window of the service was closed: it may have shown an error that leads nowhere.
  private func isNotFinished() {
    begin(["XINU_OPEN": "connections", "XINU_FACTS": "1"], scene: "connections_closed")
    reach("service.google")
    comesToRest("connect.personal")
    shot("first-google")
    tap("connect.personal")
    comesToRest("help.organisation")
    shot("unanswered")
    stays("signins", 1)
    tap("help.organisation")
    comesToRest("help.request")
    // The daemon heard it: it says which part waits.
    see("help.without.acc_1_1")
    shot("administrator")
    // It signs in once more. A look at an account that never worked would say something else.
    tap("help.again")
    comesToRest("help.organisation")
    leavesItOpen()
  }

  /// A sign-in without an answer is open as long as its sheet, and no longer.
  private func leavesItOpen() {
    stays("signins", 1)
    pullDown("connection.sheet")
    wait(for: "signins", 0)
  }

  func testASignInFromACardEndsWithItsSheet() {
    begin(["XINU_FACTS": "1"], scene: "connections_lost")
    open("poppy")
    tap("action.sign_in")
    comesToRest("help.organisation")
    leavesItOpen()
  }
  func testAClosedWindowLeadsOnLight() { isNotFinished() }
  func testAClosedWindowLeadsOnLargest() {
    look = "largest"
    isNotFinished()
  }

  func testAnAccountAtWorkIsToldWhomItNeeds() {
    begin(["XINU_OPEN": "connections"], scene: "connections_closed")
    reach("service.microsoft")
    comesToRest("connect.work")
    tap("connect.work")
    comesToRest("work.continue")
    shot("work")
    tap("work.continue")
    comesToRest("guide.open")
  }

  func testAnotherAccountCanBeUsed() {
    begin(["XINU_OPEN": "connections"], scene: "connections_choice")
    tap("connection.acc_firm")
    comesToRest("help.sign_in")
    shot("lost")
    tap("help.sign_in")
    comesToRest("choice.another")
    shot("choice")
  }
}

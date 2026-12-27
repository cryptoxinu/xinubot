import Foundation
import SwiftUI
import Testing
import XinuCards
import XinuCompat
import XinuDemo
import XinuProtocol
import XinuSigning

@testable import XinuFeatures
@testable import XinuSync

/// The owner signs a bot in at a site, from the card to its end (R-619).
@MainActor @Suite struct SiteSignInTests {
  private typealias Scene = SiteScene

  // MARK: The way

  @Test func aLoginGoesOnceIntoThePageThatIsShown() async throws {
    let scene = try await Scene()
    let flow = await scene.opened()
    #expect(flow.page == .fields && flow.fields == ["username", "password"])
    #expect(flow.address?.shown == "shop.example" && flow.address?.path == "/account/login")
    #expect(!flow.canSubmit)
    await scene.submit(flow)
    #expect(flow.said?.offer == .signedIn)
    #expect(flow.username.isEmpty && flow.password.isEmpty)
    let sites = await scene.sites()
    #expect(sites.typed.map(\.value) == [Scene.name, Scene.word])
    #expect(sites.taken.count == 2)
    #expect(sites.signed.map(\.address) == ["https://shop.example/account/login"])
    #expect(sites.signed.map(\.keep) == [false])
    // Face ID names the same place.
    #expect(scene.demo.vault.state.withLock { $0.prompts.last } == "Sign in to shop.example")
  }

  /// Only what the page asks for is asked of the owner.
  @Test func aPageWithAPasswordAloneAsksForNothingElse() async throws {
    let scene = try await Scene { $0.fields = ["password"] }
    let flow = await scene.opened()
    #expect(flow.fields == ["password"])
    flow.password = Scene.word
    #expect(flow.canSubmit)
    await flow.submit()
    #expect(flow.said?.offer == .signedIn)
    #expect(await scene.sites().taken.map(\.field) == ["password"])
  }

  @Test func aFieldThatNobodyKnowsLeadsToThePage() async throws {
    let scene = try await Scene { $0.fields = ["password", "birthday"] }
    let flow = await scene.opened()
    #expect(flow.said?.offer == .page)
    try await eventually("given back") { await scene.sites().dropped.count == 1 }
  }

  @Test func aWrongPasswordIsAskedForOnceMore() async throws {
    let scene = try await Scene()
    let flow = await scene.opened()
    await scene.submit(flow, "another-one")
    try await eventually("the fields are back") { flow.page == .fields }
    #expect(flow.note == "The site says that the name or the password is wrong.")
    #expect(flow.username.isEmpty && flow.password.isEmpty)
    await scene.submit(flow)
    #expect(flow.said?.offer == .signedIn)
    let sites = await scene.sites()
    #expect(sites.begun == 2 && Set(sites.signed.map(\.attempt)).count == 2)
  }

  @Test func aCodeGoesWithTheSameSignature() async throws {
    let scene = try await Scene { $0.code = Scene.code }
    let flow = await scene.opened()
    await scene.submit(flow)
    #expect(flow.page == .code)
    flow.code = "111111"
    await flow.submitCode()
    #expect(flow.page == .code && flow.note == SiteWords.codeAgain && flow.code.isEmpty)
    flow.code = " \(Scene.code) "
    await flow.submitCode()
    #expect(flow.said?.offer == .signedIn)
    #expect(await scene.sites().signed.count == 1)
    #expect(scene.demo.vault.state.withLock { $0.prompts.count } == 1)
  }

  /// The owner looks for the code in another app. The page keeps waiting for that, and for nothing else.
  @Test func theCodeCanBeFetchedElsewhere() async throws {
    let scene = try await Scene { $0.code = Scene.code }
    let flow = await scene.opened()
    await scene.submit(flow)
    flow.code = "24"
    flow.left()
    #expect(flow.code.isEmpty && flow.page == .code)
    await flow.cameBack()
    #expect(flow.page == .code)
    flow.code = Scene.code
    await flow.submitCode()
    #expect(flow.said?.offer == .signedIn)
    #expect(await scene.sites().dropped.isEmpty)
  }

  @Test(arguments: [
    (SignInWhy.toConfirm, SiteSignInFlow.Offer.done), (.unconfirmed, .page),
    (.challengeLost, .close), (.replaced, .close), (.hostLocked, .again), (.pageChanged, .again),
  ])
  func whatComesNextIsWhatTheMacSays(why: SignInWhy, offer: SiteSignInFlow.Offer) async throws {
    let scene = try await Scene { $0.ends = why }
    let flow = await scene.opened()
    await scene.submit(flow)
    #expect(flow.said?.offer == offer)
    #expect(flow.said?.words.isEmpty == false)
  }

  /// A step that this version does not know leads to the page, where the owner can always go on.
  @Test func anErrorHasTheSameSteps() async throws {
    let scene = try await Scene { $0.refuses = .wrongPage }
    let flow = await scene.opened()
    #expect(flow.said?.offer == .page)
    #expect(flow.said?.words.contains("not on this site’s own address") == true)
  }

  @Test(arguments: ["under_way", "told_once", "no_code", "sent"])
  func theFourWithoutAStepHaveWords(reason: String) throws {
    let alone = try #require(SiteWords.alone(reason))
    #expect(!alone.words.isEmpty && !alone.words.contains("_"))
  }

  // MARK: The address

  /// The card, the page and the signature name one place, or nothing goes anywhere.
  @Test(arguments: [
    "https://sh0p.example/account/login", "http://shop.example/account/login",
    "https://shop.example:8443/account/login", "https://shop.example@other.example/login",
    "https://login.shop.example/", "not an address",
  ])
  func anotherAddressThanTheCardHasGetsNothing(page: String) async throws {
    let scene = try await Scene { $0.page = page }
    let flow = await scene.opened()
    #expect(flow.said == SiteSignInFlow.Said(words: SiteWords.elsewhere, more: nil, offer: .page))
    await scene.submit(flow)
    let sites = await scene.sites()
    #expect(sites.taken.isEmpty && sites.signed.isEmpty)
    try await eventually("the page is given back") { await scene.sites().dropped.count == 1 }
  }

  /// The code goes where the login went.
  @Test func aCodeForAnotherAddressIsNotSent() async throws {
    let scene = try await Scene { $0.code = Scene.code }
    let flow = await scene.opened()
    await scene.submit(flow)
    await scene.demo.daemon.turn { [card = scene.card] in
      $0.sites.pages[card]?.page = "https://shop.example/other"
    }
    flow.code = Scene.code
    await flow.submitCode()
    #expect(flow.said?.offer == .page)
    #expect(await !scene.sites().taken.contains { $0.field == "code" })
  }

  @Test func anAddressThatLooksLikeAnotherIsStoppedFirst() async throws {
    let scene = try await Scene { $0.page = "https://xn--pple-43d.example/login" }
    let ask = SiteAsk(
      card: scene.card, account: scene.ask.account,
      site: SitePage(
        label: "Fruit", address: "https://xn--pple-43d.example",
        computer: scene.ask.site.computer, tab: scene.ask.site.tab, until: scene.ask.site.until))
    let flow = SiteSignInFlow(ask, workspace: scene.workspace, stage: scene.stage)
    await flow.begin()
    guard case .strange(let strange) = flow.page else {
      Issue.record("it was not stopped: \(flow.page)")
      return
    }
    // Its letters are shown as the address has them.
    #expect(flow.address?.shown == "xn--pple-43d.example")
    flow.insist(on: strange)
    #expect(flow.page == .fields)
  }

  // MARK: Lost, slow and late

  /// The answer to the last field is lost. The password does not go a second time.
  @Test func aCutAfterThePasswordSendsNothingAgain() async throws {
    let scene = try await Scene()
    let flow = await scene.opened()
    await scene.demo.daemon.turn { $0.lostRoutes["/password"] = 1 }
    await scene.submit(flow)
    #expect(flow.said == SiteSignInFlow.Said(words: SiteWords.cut, more: nil, offer: .again))
    #expect(await scene.asked("/password").count == 1)
    #expect(await scene.sites().signed.isEmpty)
    #expect(flow.password.isEmpty)
    try await eventually("back") { scene.workspace.link.isLive }
    await flow.again()
    #expect(flow.page == .fields && !flow.canSubmit)
  }

  /// The Mac tells what the page asks for only once, so a lost answer begins the page anew.
  @Test func aLostPageIsAskedForAgain() async throws {
    let scene = try await Scene()
    await scene.demo.daemon.turn { $0.lostRoutes["/stage"] = 1 }
    let flow = await scene.opened()
    #expect(flow.page == .fields)
    #expect(await scene.sites().begun == 2)
  }

  @Test func theAnswerOfTheSignatureMayBeLost() async throws {
    let scene = try await Scene { $0.slow = 2 }
    let flow = await scene.opened()
    await scene.demo.daemon.turn { $0.lostRoutes["/fill"] = 1 }
    await scene.submit(flow)
    #expect(flow.said?.offer == .signedIn)
    let sites = await scene.sites()
    #expect(sites.signed.count == 1 && sites.typed.count == 2)
    #expect(Set(await scene.asked("/fill").map(\.body)).count == 1)
  }

  /// No spinner without an end: the owner hears that nobody knows, and the same request asks once more.
  @Test func aMacThatFallsSilentIsSaidSo() async throws {
    let scene = try await Scene()
    let flow = await scene.opened()
    flow.patience = 0.1
    let fallsSilent = ErrorBody(code: .nodeOffline, message: "", retryable: true)
    await scene.demo.daemon.turn {
      $0.refusals["/accounts"] = fallsSilent
      $0.refusalsAreSigned = false
    }
    let ends = Task { await scene.submit(flow) }
    // The fields are not among these routes, so the login is there and only its answer never comes.
    try await eventually("signed") { await !scene.asked("/fill").isEmpty }
    await scene.demo.daemon.turn { $0.unreachable = .hostSilent }
    await ends.value
    #expect(flow.said?.offer == .look)
    await scene.demo.daemon.turn {
      $0.unreachable = nil
      $0.refusals = [:]
      $0.refusalsAreSigned = true
    }
    await scene.workspace.retry()
    try await eventually("back") { scene.workspace.link.isLive }
    flow.patience = 45
    await flow.look()
    #expect(flow.said?.offer == .signedIn)
    #expect(await scene.sites().typed.count == 2)
  }

  @Test func aLostCodeIsAskedAboutAndNotTypedTwice() async throws {
    let scene = try await Scene { $0.code = Scene.code }
    let flow = await scene.opened()
    await scene.submit(flow)
    await scene.demo.daemon.turn { $0.lostRoutes["/code"] = 1 }
    flow.code = Scene.code
    await flow.submitCode()
    #expect(flow.said?.offer == .signedIn)
    let codes = await scene.asked("/code").map { String(decoding: $0.body, as: UTF8.self) }
    #expect(codes.filter { $0.contains(Scene.code) }.count == 1)
    #expect(await scene.sites().typed.filter { $0.field == "code" }.count == 1)
  }

  @Test func theTimeRunsOut() async throws {
    let scene = try await Scene { $0.lasts = 1 }
    let flow = await scene.opened()
    (flow.username, flow.password) = (Scene.name, Scene.word)
    try await eventually("over") { flow.said?.words == SiteWords.timeOver }
    #expect(flow.said?.offer == .again && flow.until == nil)
    #expect(flow.username.isEmpty && flow.password.isEmpty)
    #expect(await scene.sites().taken.isEmpty)
    try await eventually("given back") { await scene.sites().dropped.count == 1 }
  }

  // MARK: Away and closed

  @Test func anotherAppInFrontEmptiesTheFieldsAndGivesThePageBack() async throws {
    let scene = try await Scene()
    let flow = await scene.opened()
    (flow.username, flow.password) = (Scene.name, Scene.word)
    flow.left()
    #expect(flow.username.isEmpty && flow.password.isEmpty && flow.page == .opening)
    try await eventually("given back") { await scene.sites().dropped.count == 1 }
    await flow.cameBack()
    #expect(flow.page == .fields && flow.password.isEmpty)
    #expect(await scene.sites().begun == 2)
  }

  @Test func theLockGivesThePageBack() async throws {
    let scene = try await Scene()
    let flow = await scene.opened()
    flow.password = Scene.word
    await scene.demo.client.take(.locked)
    try await eventually("given back") { await scene.sites().dropped.count == 1 }
    flow.closed()
    #expect(flow.password.isEmpty)
    #expect(await scene.sites().dropped.count == 1)
  }

  @Test func aSheetThatIsClosedGivesThePageBackOnce() async throws {
    let scene = try await Scene()
    let flow = await scene.opened()
    flow.password = Scene.word
    flow.close()
    flow.closed()
    #expect(flow.isDone && flow.password.isEmpty)
    try await eventually("given back") { await scene.sites().dropped.count == 1 }
  }

  /// The sheet goes while the page still opens.
  @Test func aPageThatOpensTooLateIsGivenBack() async throws {
    let scene = try await Scene()
    let flow = scene.flow()
    await scene.demo.daemon.turn { $0.holdsAnswer = "/accounts/\(scene.ask.account)/stage" }
    flow.start()
    try await eventually("it waits") { await scene.demo.daemon.waiting == 1 }
    flow.closed()
    await scene.demo.daemon.letGo()
    try await eventually("given back") { await scene.sites().dropped.count == 1 }
    #expect(flow.page == .opening)
  }

  /// What was sent goes on without the sheet.
  @Test func whatWasSentIsNotTakenBack() async throws {
    let scene = try await Scene()
    let flow = await scene.opened()
    await scene.submit(flow)
    flow.closed()
    try await Task.sleep(for: .milliseconds(50))
    #expect(await scene.sites().dropped.isEmpty)
  }

  @Test func faceIDThatIsClosedCanBeAskedAgain() async throws {
    let scene = try await Scene()
    let flow = await scene.opened()
    scene.closesFaceID()
    await scene.submit(flow)
    #expect(flow.page == .signature && flow.password.isEmpty)
    #expect(await scene.sites().signed.isEmpty)
    await flow.sign()
    #expect(flow.said?.offer == .signedIn)
    #expect(await scene.sites().taken.count == 2)
  }

  // MARK: Kept, and whose it is

  /// Nothing is promised while the Mac cannot keep a login.
  @Test func keepingIsOfferedOnlyWhereTheMacCan() async throws {
    let scene = try await Scene()
    let flow = await scene.opened()
    #expect(!flow.canKeep)
    flow.keep = true
    await scene.submit(flow)
    #expect(flow.said?.more == nil)
    #expect(await scene.sites().signed.map(\.keep) == [false])

    let other = try await Scene { $0.canKeep = true }
    let keeping = await other.opened()
    #expect(keeping.canKeep)
    await other.submit(keeping)
    #expect(await other.sites().signed.map(\.keep) == [true])
    #expect(keeping.said?.more == SiteWords.notKept)
  }

  @Test(arguments: [true, false]) func whoseAccountItIsIsSaidByTheOwner(same: Bool) async throws {
    let scene = try await Scene()
    let flow = scene.flow {
      $0 = SiteAsk(
        card: $0.card, account: $0.account,
        site: SitePage(
          label: "Olive shop", address: $0.site.address, computer: $0.site.computer,
          tab: $0.site.tab, until: $0.site.until, asksSame: true), isDone: true)
    }
    flow.start()
    #expect(flow.page == .same)
    await flow.answer(same: same)
    #expect(flow.isDone)
    #expect(
      await scene.sites().answers
        == [.object(["action": .string("done"), "same": .bool(same)])])
    // The page was never asked for a login.
    #expect(await scene.sites().begun == 0)
  }

  @Test func doneAsksWhoseItIsOnlyWhereTheCardSaysSo() async throws {
    let scene = try await Scene { $0.hasNoName = true }
    let flow = await scene.opened()
    await scene.submit(flow)
    #expect(flow.said?.offer == .done)
    // The card learned meanwhile that somebody was signed in there before.
    await scene.demo.daemon.update(scene.card) { card in
      guard case .signIn(var body) = card.body else { return }
      body.site?.asksSame = true
      card.body = .signIn(body)
    }
    try await eventually("here") {
      guard case .signIn(let body)? = try await scene.workspace.store.card(scene.card)?.body
      else { return false }
      return body.site?.asksSame == true
    }
    await flow.done()
    #expect(flow.page == .same)

    let other = try await Scene { $0.hasNoName = true }
    let plain = await other.opened()
    await other.submit(plain)
    await plain.done()
    #expect(plain.isDone)
    #expect(await other.sites().answers == [.object(["action": .string("done")])])
  }

  // MARK: The card

  @Test func theCardHasThreeWays() throws {
    let samples = Samples()
    let card = samples.card(Samples.site())
    let actions = SignInModule.actions(try SignInModule.model(card), status) + part(card)
    #expect(actions.map(\.id) == ["sign_in", "site.page", "site.done"])
    guard case .open(SiteSignInSurface.id, let parameters) = actions[0].effect,
      case .open(ComputerSurface.id, let page) = actions[1].effect,
      case .answer(let done) = actions[2].effect
    else {
      Issue.record("other ways")
      return
    }
    #expect(SiteAsk(parameters) == SiteAsk(card.id, try SignInModule.model(card)))
    #expect(page == ["id": "cmp_browser_personal", "at": "lse_01JZ0000000000000000000001"])
    #expect(done == CardAnswerBody(action: "done"))
  }

  @Test func doneOnTheCardAsksFirstWhereItMust() throws {
    let card = Samples().card(Samples.site(asksSame: true))
    guard case .open(SiteSignInSurface.id, let parameters)? = part(card).last?.effect else {
      Issue.record("it answers at once")
      return
    }
    #expect(SiteAsk(parameters)?.isDone == true)
  }

  /// Cards from before there were sites, and those of connections and plans, stay as they are.
  @Test func otherCardsAreAsTheyWere() throws {
    for body in [Samples.lostConnection, Samples.signIn] {
      let card = Samples().card(body)
      let actions = SignInModule.actions(try SignInModule.model(card), status) + part(card)
      for action in actions {
        if case .open(let surface, _) = action.effect {
          #expect(surface != SiteSignInSurface.id && surface != ComputerSurface.id)
        }
      }
      #expect(actions.contains { $0.id == "sign_in" } && actions.contains { $0.id == "give_up" })
    }
    #expect(NeedWords.question(Samples().card(Samples.lostConnection)) == "Sign in again?")
    #expect(NeedWords.question(Samples().card(Samples.site())) == "Sign in to shop.example?")
  }

  private let status = CardStatus(state: .open, now: Date())
  private func part(_ card: CardRecord) -> [CardAction] { SignInPart.actions(card, status) }

  // MARK: Nothing of it stays

  /// Whatever the app holds after a sign-in: its requests, its store, its words, the pasteboard and the notices.
  @Test func whatWasTypedIsNowhere() async throws {
    let scene = try await Scene { $0.code = Scene.code }
    let flow = await scene.opened()
    await scene.submit(flow)
    flow.code = Scene.code
    await flow.submitCode()
    #expect(flow.said?.offer == .signedIn)
    let secrets = [Scene.name, Scene.word, Scene.code]
    let has = { (text: String) in secrets.contains { text.contains($0) } }
    // Each value is in one request, and the signed text has none.
    for (secret, end) in zip(secrets, ["/username", "/password", "/code"]) {
      let with = await scene.demo.daemon.seen.filter {
        String(decoding: $0.body, as: UTF8.self).contains(secret)
      }
      #expect(with.count == 1 && with.first?.path.hasSuffix(end) == true)
    }
    #expect(try await scene.workspace.store.outbox().isEmpty)
    #expect(try await scene.workspace.store.unsentTexts() == 0)
    #expect(!has("\(flow.page) \(flow.note ?? "") \(scene.ask.parameters)"))
    #expect(!has(String(describing: scene.stage.problem)))
    // A crash or a log that prints the sheet has none of it either.
    var dumped = ""
    dump(flow, to: &dumped, maxDepth: 6)
    #expect(!has(dumped))
  }

  #if os(macOS)
    /// The voice says what a field is for, and never what is in it.
    @Test func noVoiceSaysWhatIsTyped() async throws {
      let scene = try await Scene { $0.isNew = true }
      let flow = await scene.opened()
      (flow.username, flow.password) = (Scene.name, Scene.word)
      let heard = Heard(SiteSignInPage(flow: flow))
      let words = heard.words.joined(separator: "\n")
      #expect(!words.contains(Scene.name) && !words.contains(Scene.word), "\(heard.all)")
      #expect(words.contains("shop.example"), "\(heard.all)")
      #expect(words.contains(SiteWords.isNew), "\(heard.all)")
      for word in ["Email or name", "Password", "Sign in", "Cancel"] {
        #expect(words.contains(word), "\(word) is missing in \(heard.all)")
      }
    }
  #endif
}

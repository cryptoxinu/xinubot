import Foundation
import Look
import SwiftUI
import Testing
import XinuDemo
import XinuProtocol
import XinuSecurity
import XinuSigning
import XinuStore
import XinuVerify

@testable import XinuCards
@testable import XinuFeatures
@testable import XinuSync

#if os(macOS)
  import AppKit
#endif

/// The lock of the app on its screens (R-703, R-704): what stays in the field, what a page signs, and what is signed
/// without one. The rules behind it are in `OwnerLockTests`.
@MainActor @Suite("app.lock") struct AppLockTests {
  @MainActor private struct Scene {
    let demo: Demo
    let workspace: Workspace
    let stage: Stage

    var composer: ComposerState { .of(Samples().thread, in: workspace) }
    func answer(_ next: SoftwareVault.Prompt) {
      demo.vault.state.withLock { $0.nextPrompt = next }
    }
    func faces() -> Int { demo.vault.state.withLock { $0.prompts.count } }
    func messages() async -> Int {
      await demo.daemon.seen.count { $0.path.hasSuffix("/messages") && $0.method == "POST" }
    }
    func decisions() async throws -> [DecisionRequest] {
      try await demo.daemon.seen.filter { $0.path.hasSuffix("/decision") }
        .map { try JSONDecoder().decode(DecisionRequest.self, from: $0.body) }
    }
  }

  private func scene(
    _ scenario: Demo.Scenario = .empty, _ set: (inout FakeLock) -> Void = { _ in }
  ) async throws -> Scene {
    let (demo, workspace) = try await open(scenario)
    var lock = FakeLock()
    set(&lock)
    await demo.daemon.turn { [lock] in $0.lock = lock }
    try await workspace.readLock()
    return Scene(
      demo: demo, workspace: workspace,
      stage: Stage(host: workspace, catalog: Catalog(registrations)))
  }

  private func add(_ card: CardRecord, to scene: Scene) async throws {
    await scene.demo.daemon.add(card: card)
    await scene.demo.daemon.run(Samples.run, .needsOwner, needs: .approval, in: card.threadId)
    try await eventually("the card is here") {
      try await scene.workspace.store.card(card.id) != nil
    }
  }

  @Test func aConflictKeepsTheChoiceUntilTheOwnerTriesAgain() async throws {
    let it = try await scene()
    let model = LockSettingsModel(it.workspace)
    await model.read()
    let daemon = it.demo.daemon
    await daemon.turn { $0.holds = "/lock/settings" }
    let saving = Task { await model.set(.idle(30)) }
    do {
      try await eventually("the signature is on its way") {
        await daemon.seen.contains { $0.path == "/lock/settings" }
      }
    } catch {
      await daemon.letGo()
      throw error
    }
    await daemon.turn {
      $0.lock?.rev = 1
      $0.lock?.pausesStanding = true
    }
    await daemon.letGo()
    await saving.value
    #expect(model.lock?.rev == 1 && model.lock?.pausesStanding == true)
    #expect(model.lock?.idleMinutes == 15 && model.problem != nil)
    #expect(model.retry == .idle(30))
    let requests = await daemon.seen.map(\.path).filter { $0.hasPrefix("/lock") }
    #expect(requests.count { $0 == "/lock/settings" } == 1)
    #expect(requests.last == "/lock")

    await model.set(try #require(model.retry))
    #expect(model.lock?.rev == 2 && model.lock?.pausesStanding == true)
    #expect(model.lock?.idleMinutes == 30 && model.retry == nil && model.problem == nil)
    #expect(await daemon.seen.count { $0.path == "/lock/settings" } == 2)
  }

  // MARK: The field

  @Test func wordsThatWereNotSentStayAndHaveTwoWaysOn() async throws {
    let it = try await scene()
    let composer = it.composer
    await composer.load()
    composer.text = "Book the boat"
    it.answer(.cancel)
    #expect(await composer.send() == false)
    #expect(composer.text == "Book the boat" && composer.wasNotOpened && composer.problem == nil)
    #expect(await it.messages() == 0)

    composer.text = "Book the big boat"
    #expect(!composer.wasNotOpened, "whoever goes on writing has read it")
    it.answer(.cancel)
    #expect(await composer.send() == false && composer.wasNotOpened)
    let asked = it.faces()
    #expect(await composer.send(checked: true))
    #expect(composer.text.isEmpty && !composer.wasNotOpened && it.faces() == asked)
    try await eventually("it went without a proof") { await it.messages() == 1 }

    // That was for the one message alone.
    composer.text = "And a skipper"
    it.answer(.accept)
    #expect(await composer.send())
    #expect(it.faces() == asked + 1)
  }

  @Test func twoTapsOnSendAreOneMessage() async throws {
    let it = try await scene()
    let composer = it.composer
    await composer.load()
    composer.text = "Book the boat"
    async let first = composer.send()
    async let second = composer.send()
    let sent = await [first, second]
    #expect(sent.count { $0 } == 1)
    try await eventually("one") { await it.messages() == 1 }
  }

  // MARK: No lock

  @Test func withoutALockNothingOfItIsSeen() async throws {
    let (_, workspace) = try await open(.empty)
    #expect(workspace.lock?.known == nil && !workspace.signsOrdered)
    let composer = ComposerState.of(Samples().thread, in: workspace)
    await composer.load()
    composer.text = "Book the boat"
    #expect(await composer.send() && !composer.wasNotOpened)
  }

  // MARK: The PIN

  @Test func aNewPinIsTypedTwiceAndIsNotEasy() async throws {
    let it = try await scene()
    let model = PinModel(it.workspace)
    #expect(!model.hasPin && model.way == .look && model.ways == [.look, .recoveryKey])
    (model.new, model.again) = ("482913", "482931")
    await model.save()
    #expect(model.problem == "The two PINs are not the same." && !model.hasPin)
    (model.new, model.again) = ("4829", "4829")
    await model.save()
    #expect(model.problem?.contains("at least 6 digits") == true)
    (model.new, model.again) = ("111111", "111111")
    await model.save()
    #expect(model.problem == "This PIN is easy to guess, take another one.")
    (model.new, model.again) = ("482913", "482913")
    it.answer(.cancel)
    await model.save()
    #expect(model.problem == nil && model.new == "482913" && !model.hasPin)
    it.answer(.accept)
    await model.save()
    #expect(model.hasPin && model.done != nil && model.new.isEmpty && model.again.isEmpty)
    #expect(await it.demo.daemon.lock?.pin == "482913")
  }

  @Test func aPinIsChangedByTheOldOneOrTheRecoveryKey() async throws {
    let it = try await scene { $0.pin = "482913" }
    let model = PinModel(it.workspace)
    #expect(model.ways == [.look, .old, .recoveryKey])
    (model.way, model.old, model.new, model.again) = (.old, "000001", "739155", "739155")
    await model.save()
    #expect(model.problem == "That is not your PIN. You can try 9 more times.")
    #expect(model.new == "739155" && model.old.isEmpty)
    model.way = .recoveryKey
    model.key = "wrong"
    await model.save()
    #expect(model.problem == "This is not the recovery key of this Xinu Bot.")
    model.key = " right key "
    await model.save()
    #expect(model.problem == nil && model.key.isEmpty)
    #expect(await it.demo.daemon.lock?.pin == "739155")
    model.way = .look
    await model.turnOff()
    #expect(!model.hasPin)
    #expect(await it.demo.daemon.lock?.pin == nil)
  }

  @Test func eachAnswerToAPinHasWords() {
    let now = Date(timeIntervalSince1970: 1_800_000_000)
    #expect(LockWords.problem(PinTry.open, now: now) == nil)
    for said: PinTry in [
      .wrong(left: 1), .wrong(left: 4), .wait(until: now + 60), .rests, .noLink, .failed,
    ] { #expect(LockWords.problem(said, now: now)?.isEmpty == false) }
    #expect(LockWords.problem(.rests, now: now)?.contains("it works again") == true)
  }

  // MARK: What waited

  private func request(_ actions: [ActionId], id: String = "msg_1") -> ClosedRequest {
    let samples = Samples()
    return ClosedRequest(
      id: id, way: .siri, who: "iPhone", bot: "poppy", asks: "Put dinner in my calendar",
      at: samples.at(minutes: -12), threadId: samples.thread, actions: actions, deviceId: "dev_1")
  }

  @Test func itWasMeSignsWhatThePageShowsWhole() async throws {
    let samples = Samples()
    let act: ActionId = "act_01JZ0000000000000000000001"
    let it = try await scene { $0.requests = [request([act])] }
    try await add(samples.card(samples.approval(act)), to: it)
    let model = ClosedRequestsModel(it.workspace, stage: it.stage)
    await model.load()
    let waiting = try #require(model.requests?.first)
    #expect(model.acts[act]?.isShownWhole == true)
    await model.claim(waiting)
    #expect(model.problem == nil && model.requests?.isEmpty == true && model.goesOn.count == 1)
    #expect(await it.demo.daemon.lock?.claimed == [waiting.id])
    try await eventually("signed") { try await it.decisions().map(\.decision) == [.once] }
    #expect(it.stage.signing == nil && it.stage.talk == nil)
  }

  /// A message to somebody is read on its sheet before it is signed.
  @Test func whatIsNotShownWholeOpensItsSheet() async throws {
    let samples = Samples()
    let act: ActionId = "act_01JZ0000000000000000000002"
    let it = try await scene { $0.requests = [request([act])] }
    try await add(samples.card(samples.floorApproval(act)), to: it)
    let model = ClosedRequestsModel(it.workspace, stage: it.stage)
    await model.load()
    #expect(model.acts[act]?.isShownWhole == false)
    await model.claim(try #require(model.requests?.first))
    #expect(await it.demo.daemon.lock?.claimed.count == 1)
    #expect(try await it.decisions().isEmpty)
    guard case .decision(let approval, .once)? = it.stage.signing?.request else {
      Issue.record("no sheet")
      return
    }
    #expect(approval.actionId == act)
  }

  /// This device has not heard of the act yet, so it leads to the talk and signs nothing.
  @Test func anActThatIsNotHereLeadsToTheTalk() async throws {
    let it = try await scene { $0.requests = [request(["act_unknown"])] }
    let model = ClosedRequestsModel(it.workspace, stage: it.stage)
    await model.load()
    await model.claim(try #require(model.requests?.first))
    #expect(it.stage.talk == Samples().thread && it.stage.signing == nil)
    #expect(try await it.decisions().isEmpty)
  }

  @Test func notMeAsksForNothingAndAClosedFaceChangesNothing() async throws {
    let it = try await scene { $0.requests = [request([]), request([], id: "msg_2")] }
    let model = ClosedRequestsModel(it.workspace, stage: it.stage)
    await model.load()
    let all = try #require(model.requests)
    it.answer(.cancel)
    await model.claim(all[0])
    #expect(model.problem != nil && model.requests?.count == 2 && model.goesOn.isEmpty)
    #expect(await it.demo.daemon.lock?.claimed.isEmpty == true)
    let asked = it.faces()
    await model.deny(all[1])
    #expect(it.faces() == asked && model.requests?.map(\.id) == [all[0].id])
    #expect(await it.demo.daemon.lock?.denied == [all[1].id])
  }

  @Test func closingOneWindowLeavesThePinInTheOther() async throws {
    let it = try await scene { $0.pin = "482913" }
    let first = ThreadModel(Samples().thread, workspace: it.workspace)
    let second = ThreadModel(first.id, workspace: it.workspace)
    first.pin.appear()
    second.pin.appear()
    defer { second.pin.disappear() }
    await first.composer.load()
    first.composer.text = "Book the boat"
    it.answer(.cancel)
    #expect(await first.submit() == nil)
    first.pin.disappear()
    #expect(second.composer.text == "Book the boat" && second.composer.wasNotOpened)
    let opening = Task { await second.openWithPin() }
    defer { opening.cancel() }
    try await eventually("the remaining window asks for the PIN") { second.pin.question != nil }
    let question = try #require(second.pin.question)
    #expect(first.pin.question == nil)
    await question.type("482913")
    try #require(question.last == .open)
    #expect(await opening.value)
    #expect(await second.submit() == first.id)
    try await eventually("one message") { await it.messages() == 1 }
    #expect(first.composer.text.isEmpty && second.pin.question == nil)
  }

  @Test(arguments: [true, false])
  func aCancelledNewThreadKeepsItsDestinationAndFile(usePin: Bool) async throws {
    let it = try await scene(.talks) { $0.pin = "482913" }
    var rosters = it.workspace.store.observeRoster().makeAsyncIterator()
    var talk: ThreadId?
    while talk == nil, let now = await rosters.next() {
      talk = now.threads.first { $0.thread.bot == "poppy" }?.id
    }
    let id = try #require(talk)
    let model = ThreadModel(id, workspace: it.workspace)
    let task = Task { await model.follow() }
    defer { task.cancel() }
    try await eventually("loaded") { model.isLoaded && model.content.thread != nil }
    await model.composer.hydrate()
    model.composer.text = "Book the boat"
    let file = try await it.workspace.attach(
      Data("map".utf8), name: "map.txt", mediaType: "text/plain")
    try await model.composer.add(file)
    let blocks = try #require(model.composer.blocks())
    it.answer(.cancel)
    #expect(await model.askInNewThread() == nil)
    #expect(model.composer.text == "Book the boat" && model.composer.wasNotOpened)
    #expect(
      await it.demo.daemon.seen.contains { $0.method == "POST" && $0.path == "/threads" } == false)
    #expect(model.composer.blocks() == blocks)
    let asked = it.faces()
    let pin = model.pin
    pin.appear()
    defer { pin.disappear() }
    if usePin {
      let opening = Task { await model.openWithPin() }
      defer { opening.cancel() }
      try await eventually("the PIN is offered") { pin.question != nil }
      let question = try #require(pin.question)
      await question.type("482913")
      try #require(question.last == .open)
      #expect(await opening.value)
    }
    let other = try #require(await model.submit(withoutOpening: !usePin))
    #expect(other != id && it.faces() == asked)
    try await eventually("the file and words went to the new talk only") {
      await it.demo.daemon.messages.contains { $0.threadId == other && $0.blocks == blocks }
    }
    #expect(await it.demo.daemon.messages.filter { $0.blocks == blocks }.count == 1)
    #expect(model.composer.typed.isEmpty && !model.composer.wasNotOpened)
  }

  // MARK: Ordered

  private func ordered(
    _ id: ActionId = "act_01JZ0000000000000000000001", card: CardId = "crd_ordered",
    isOrdered: Bool? = true, earlier: [EarlierCopy] = []
  ) -> CardRecord {
    let samples = Samples()
    guard case .approval(var body) = samples.approval(id) else { fatalError("no approval") }
    body.ordered = isOrdered
    body.earlier = earlier
    return samples.card(.approval(body), id: card)
  }

  private func signer(_ it: Scene, isOpen: Bool = true) -> OrderedSigner {
    let signer = OrderedSigner(it.workspace, stage: it.stage)
    signer.isOpen = { [workspace = it.workspace] in isOpen && workspace.signsOrdered }
    return signer
  }

  private func openApp(_ it: Scene) async {
    await it.workspace.openAgain()
    #expect(it.workspace.signsOrdered)
  }

  /// The composer earns the receipt and only an accepted routine earns the local approval.
  @Test(arguments: ["once", "approved", "missing", "otherVersion", "otherDigest"])
  func automaticTextsUseTheProvedMessageAndLocalRoutine(_ test: String) async throws {
    let it = try await scene()
    let workspace = it.workspace
    let daemon = it.demo.daemon
    let orders = workspace.textOrders
    orders.signingEnabled = true
    let thread = ThreadRecord(
      id: Samples().thread, bot: "poppy", space: "personal", title: "Studio", sessionNo: 1,
      labels: Labels(spaces: [], private: false, untrusted: false, privateSources: []),
      createdAt: workspace.now().millis)
    await daemon.turn { $0.script = nil }
    await daemon.add(thread: thread)
    try await eventually("the conversation is here") {
      try await workspace.store.thread(thread.id, limit: 1).thread != nil
    }
    await openApp(it)
    let once = test == "once"
    let words =
      once
      ? "Text Ada, Kit and Jo separately that the studio opens at ten."
      : "Every Friday text Ada, Kit and Jo separately that the studio opens at ten."
    let composer = it.composer
    await composer.load()
    composer.text = words
    try #require(await composer.send())
    try await eventually("the Mac accepted the proved message") { orders.changes == 1 }
    let message = try #require(await daemon.messages.first { $0.role == .owner })
    let run = try #require(message.runId)
    let ref = AutomationRef(bot: thread.bot, slug: "opening", version: 3, digest: sha256Hex("plan"))
    if !once, test != "missing" {
      var local = ref
      if test == "otherVersion" { local.version -= 1 }
      if test == "otherDigest" { local.digest = sha256Hex("other plan") }
      let enable = OwnerAutomation(
        expiresAt: 0, epoch: 0, deviceId: "", nonce: "", purpose: .enable, items: [local])
      try #require(try await workspace.submit(.automation(enable), reason: "Enable the routine"))
      #expect(orders.changes == 2)
    }

    let destinations = ["ada", "kit", "jo"].map {
      TextWorkDestination(
        account: "home", binding: 1, chat: "chat_\($0)", participants: ["\($0)@example.org"],
        group: false)
    }
    let first = destinations[0]
    let time = workspace.now().millis
    let order = TextWorkOrder(
      orderId: UUID().uuidString.lowercased(), workId: once ? run : ref.slug,
      revision: once ? 1 : ref.version,
      messageId: message.id, workDigest: once ? sha256Hex(words) : ref.digest,
      scope: once ? .once : .routine, bot: thread.bot, space: thread.space,
      account: first.account, binding: first.binding, chat: first.chat,
      participants: first.participants, group: first.group, purpose: words,
      perRun: destinations.count, perDay: destinations.count, issuedAt: time,
      expiresAt: time + (once ? 60_000 : 180 * 86_400_000), epoch: await daemon.epoch,
      deviceId: workspace.deviceId, destinations: destinations, timeZone: "America/New_York",
      total: once ? destinations.count : nil, schedule: once ? nil : "Fridays at 8 am",
      ownId: once ? nil : "own_1")
    let card = TextWorkCard(ordered: true, order: order, state: .pending)
    let signPath = "/text-orders/\(order.orderId)/sign"
    await daemon.turn {
      $0.beside = { _, path, _ in
        switch path {
        case "/text-orders": return try JSONEncoder().encode(TextWorkList(orders: [card]))
        case signPath:
          return try JSONEncoder().encode(TextWorkResult(active: true))
        default: return nil
        }
      }
    }
    let before = it.faces()
    let signatures = it.demo.vault.state.withLock { $0.signedByLook }
    let reader = signer(it)
    reader.takeTexts()
    reader.takeTexts()
    await reader.settled()
    let posts = await daemon.seen.filter { $0.method == "POST" && $0.path == signPath }
    let allowed = once || test == "approved"
    #expect(it.faces() == before && it.stage.signing == nil)
    #expect(it.demo.vault.state.withLock { $0.signedByLook } == signatures + (allowed ? 1 : 0))
    #expect(posts.count == (allowed ? 1 : 0))
    if allowed {
      let post = try #require(posts.first)
      let signed = try JSONDecoder().decode(SignTextWork.self, from: post.body).signed
      let key = try #require(try it.demo.vault.signers(workspace.keys).approval).publicKey
      let canonical = try canonicalJson(order)
      #expect(signed.body == canonical)
      #expect(verifySignature(canonical, signed.signature, key))
    } else {
      #expect(orders.needsReview(card) && orders.interrupted.isEmpty)
    }
  }

  @Test(arguments: [true, false])
  func aPendingOrderAfterRestartUsesOneSheetForAllRecipientsAndTimes(changed: Bool) async throws {
    let it = try await scene()
    await openApp(it)
    let orders = it.workspace.textOrders
    orders.signingEnabled = true
    let time = it.workspace.now().millis
    let destinations = ["studio", "east"].map {
      TextWorkDestination(
        account: "Messages", binding: 1, chat: $0,
        participants: ["\($0)@example.org"], group: false)
    }
    let order = TextWorkOrder(
      orderId: "weekly", workId: "opening", revision: 1, messageId: "msg_1",
      workDigest: sha256Hex("plan"), scope: .routine, bot: "poppy", space: "home",
      account: "Messages", binding: 1, chat: "studio", participants: ["studio@example.org"],
      group: false, purpose: "Remind the studios when we open.", perRun: 2, perDay: 4,
      issuedAt: time, expiresAt: time + 86_400_000, epoch: 1, deviceId: it.workspace.deviceId,
      destinations: destinations, timeZone: "America/New_York", total: 24,
      schedule: "Fridays at 8 am and 9 am", ownId: "own_1")
    let card = TextWorkCard(ordered: true, order: order, state: .pending)
    await it.demo.daemon.turn {
      $0.beside = { _, path, _ in
        switch path {
        case "/text-orders": return try JSONEncoder().encode(TextWorkList(orders: [card]))
        case "/text-orders/weekly/sign":
          return try JSONEncoder().encode(TextWorkResult(active: true))
        default: return nil
        }
      }
    }
    let before = it.faces()
    var other = card
    other.order.deviceId = "another-device"
    let foreign = SigningModel(
      SigningItem(request: .textOrder(other), card: nil), workspace: it.workspace
    ) {}
    await foreign.load()
    guard case .refused = foreign.content else {
      Issue.record("The app offered to sign an order from another device.")
      return
    }
    let reader = signer(it)
    reader.takeTexts()
    await reader.settled()
    #expect(orders.needsReview(card))
    #expect(it.faces() == before)
    await it.stage.perform(.sign(.textOrder(card)), card: nil)
    let item = try #require(it.stage.signing)
    let model = SigningModel(item, workspace: it.workspace, close: it.stage.endSigning)
    await model.load()
    guard case .textOrder(_, let terms) = model.content else {
      Issue.record("The order did not open on the signing sheet.")
      return
    }
    #expect(terms.destinations == destinations && terms.order.schedule == order.schedule)
    #expect(!model.canSign)
    model.end(of: model.reading, isVisible: true)
    #expect(model.canSign)
    if changed {
      var updated = card
      updated.order.schedule = "Every day at 8 am and 9 am"
      await it.demo.daemon.turn { [updated] in
        $0.beside = { _, path, _ in
          guard path == "/text-orders" else { return nil }
          return try JSONEncoder().encode(TextWorkList(orders: [updated]))
        }
      }
    }
    await it.workspace.touched()
    await model.sign()
    let posts = await it.demo.daemon.seen.filter { $0.path == "/text-orders/weekly/sign" }
    if changed {
      #expect(posts.isEmpty && it.faces() == before)
      #expect(!model.canSign && orders.needsReview(card))
      return
    }
    #expect(it.stage.signing == nil && !orders.needsReview(card))
    #expect(it.faces() == before + 1)
    #expect(posts.count == 1)
    let post = try #require(posts.first)
    let signed = try JSONDecoder().decode(SignTextWork.self, from: post.body)
    let expected = try canonicalJson(order)
    #expect(signed.signed.body == expected)
  }

  @Test("ordered.once: signed without a sheet, and never a second time for the same card")
  func whatWasOrderedIsSignedOnce() async throws {
    let it = try await scene()
    await openApp(it)
    let card = ordered()
    try await add(card, to: it)
    let first = signer(it)
    first.take([card])
    first.take([card])
    await first.settled()
    try await eventually("signed") { try await it.decisions().count == 1 }
    // A new connection, and the app after a new start.
    let second = signer(it)
    second.take([card])
    await second.settled()
    #expect(try await it.decisions().map(\.decision) == [.once])
    #expect(it.stage.signing == nil)
  }

  @Test("ordered.closed: nothing is signed while the app is closed or behind another one")
  func aClosedAppSignsNothing() async throws {
    let it = try await scene()
    let card = ordered()
    try await add(card, to: it)
    let closed = signer(it)
    closed.take([card])
    await closed.settled()
    await openApp(it)
    let behind = signer(it, isOpen: false)
    behind.take([card])
    await behind.settled()
    #expect(try await it.decisions().isEmpty)
    // Neither was a try, so it is signed as soon as the app is in front and open.
    let open = signer(it)
    open.take([card])
    await open.settled()
    try await eventually("signed") { try await it.decisions().count == 1 }
  }

  /// The signature fails: the card is there as before, and it is the owner's from now on.
  @Test("ordered.failed: the card stays, and nothing asks again")
  func whatCouldNotBeSignedStaysACard() async throws {
    let it = try await scene()
    await openApp(it)
    let card = ordered()
    try await add(card, to: it)
    it.demo.vault.state.withLock { state in
      state.looksEndAtOnce = true
      state.nextPrompt = .cancel
    }
    let signer = signer(it)
    signer.take([card])
    await signer.settled()
    let asked = it.faces()
    signer.take([card])
    await signer.settled()
    #expect(it.faces() == asked)
    #expect(try await it.decisions().isEmpty)
    #expect(try await it.workspace.store.card(card.id)?.state == .open)
    let status = CardStatus(now: SampleTime.now())
    #expect(it.stage.catalog.actions(card, status).contains { $0.id == "review" })
  }

  /// One that has gone already perhaps is no longer what was ordered.
  @Test func aSecondCopyIsForTheOwnerToSee() async throws {
    let it = try await scene()
    await openApp(it)
    let copy = EarlierCopy(id: "act_earlier", state: "confirmed", at: Samples().at(minutes: -30))
    let card = ordered(earlier: [copy])
    try await add(card, to: it)
    let signer = signer(it)
    signer.take([card])
    await signer.settled()
    #expect(try await it.decisions().isEmpty)
  }

  /// Two apps are open: whichever is first signs, and the other finds the card answered.
  @Test("ordered.two: with two apps open it is signed for once")
  func twoOpenAppsSignOneCardOnce() async throws {
    let phone = try await scene()
    let demo = try await Demo(.empty, beside: phone.demo, pace: .milliseconds(1))
    await demo.client.start()
    guard case .open(let workspace) = demo.client.phase else { throw CancellationError() }
    try await eventually("the second app is live") { workspace.link.isLive }
    try await workspace.readLock()
    let mac = Scene(
      demo: demo, workspace: workspace,
      stage: Stage(host: workspace, catalog: Catalog(registrations)))
    await openApp(phone)
    await openApp(mac)
    let card = ordered()
    try await add(card, to: phone)
    try await eventually("the card is on both") {
      try await workspace.store.card(card.id) != nil
    }
    let first = signer(phone)
    first.take([card])
    await first.settled()
    try await eventually("answered on both") {
      try await workspace.store.card(card.id)?.state != .open
    }
    // It still holds the card as it was when it came.
    let second = signer(mac)
    second.take([card])
    await second.settled()
    #expect(try await phone.decisions().count == 1)
    #expect(phone.stage.signing == nil && mac.stage.signing == nil)
  }

  private func orderedDraft() -> CardRecord {
    guard case .draft(var body) = Samples.draft(flags: []) else { fatalError("no draft") }
    body.ordered = true
    return Samples().card(.draft(body), id: "crd_draft")
  }

  @Test("ordered.draft: a message is made ready by the Mac and then signed without a sheet")
  func anOrderedMessageIsSigned() async throws {
    let it = try await scene()
    await openApp(it)
    let card = orderedDraft()
    try await add(card, to: it)
    let signer = signer(it)
    signer.take([card])
    await signer.settled()
    try await eventually("signed") { try await it.decisions().count == 1 }
    #expect(it.stage.signing == nil)
    #expect(await it.demo.daemon.seen.count { $0.path.hasSuffix("/prepare") } == 1)
  }

  /// The Mac would send it to somebody who was not on the card that the owner ordered.
  @Test("ordered.readers: a message for other people than the card said is not signed")
  func aMessageForOthersIsForTheOwnerToRead() async throws {
    let it = try await scene()
    await openApp(it)
    await it.demo.daemon.turn {
      $0.alterPrepared = { $0.target["to"] = .array([.string("someone@else.example")]) }
    }
    let card = orderedDraft()
    try await add(card, to: it)
    let signer = signer(it)
    signer.take([card])
    await signer.settled()
    #expect(await it.demo.daemon.seen.contains { $0.path.hasSuffix("/prepare") })
    #expect(try await it.decisions().isEmpty)
    #expect(try await it.workspace.store.card(card.id)?.state == .open)
  }

  @Test func onlyWhatIsMarkedIsLookedAt() async throws {
    let it = try await scene()
    try await add(ordered(card: "crd_plain", isOrdered: nil), to: it)
    try await add(ordered("act_01JZ0000000000000000000009", card: "crd_ordered"), to: it)
    var seen = it.workspace.store.observeOrdered().makeAsyncIterator()
    #expect(await seen.next()?.map(\.id) == ["crd_ordered"])
  }

  // MARK: Places

  @Test func noticesLeadToTheirPages() {
    let ways: [(NoticePlace.Place, String)] = [
      (.closedRequests, ClosedRequestsSurface.id), (.attempts, AttemptsSurface.id),
      (.routines, RoutinesSurface.id),
    ]
    for (place, surface) in ways {
      guard case .open(let id, _)? = NoticeModule.way(to: NoticePlace(place: place)) else {
        Issue.record("no way to \(place)")
        continue
      }
      #expect(id == surface && Catalog(registrations).hasSurface(id))
    }
  }

  @Test func aLongAttemptCanBeReadToTheLastWord() throws {
    func height(_ words: String, whole: Bool = false) throws -> Int {
      let view = AttemptWords(words: words, isWhole: whole).frame(width: 300)
        .environment(\.dynamicTypeSize, .accessibility5)
      return try #require(ImageRenderer(content: view).whole).height
    }
    let three = "One\nTwo\nThree"
    let four = three + "\nFour"
    let six = four + "\nFive\nSix"
    let seven = six + "\nSeven"
    let preview = try height(six)
    let expanded = try height(six, whole: true)
    let firstFour = try height(four)
    #expect(try height(three) < firstFour)
    #expect(try height(four + "\nFive") == preview)
    #expect(try height(seven) == preview)
    #expect(expanded > preview)
    #expect(try height(seven, whole: true) > expanded)
  }

  #if os(macOS)
    /// At first the talk shows nothing of the order. It has to look for it all the same.
    @Test func aWaitingOrderIsToldInTheTalkThatAskedForIt() async throws {
      let it = try await scene()
      let time = it.workspace.now().millis
      let message = await it.demo.daemon.id("msg")
      let talks = [Samples().thread, await it.demo.daemon.id("thr")]
      for id in talks {
        await it.demo.daemon.add(
          thread: ThreadRecord(
            id: id, bot: "poppy", space: "personal", title: "Studio", sessionNo: 1,
            labels: Labels(spaces: [], private: false, untrusted: false, privateSources: []),
            createdAt: time))
      }
      await it.demo.daemon.add(
        message: MessageRecord(
          id: message, threadId: talks[0], role: .owner, source: .owner,
          blocks: [.text(TextBlock(text: "Text the studio that we open at ten."))],
          clientOpId: UUID().uuidString.lowercased(), origin: .owner, createdAt: time))
      try await eventually("the message and the other talk are here") {
        let isThere = try await it.workspace.store.thread(talks[1], limit: 1).thread != nil
        return try await it.workspace.store.talks(of: [message]).found == [talks[0]] && isThere
      }
      let to = TextWorkDestination(
        account: "Messages", binding: 1, chat: "studio", participants: ["studio@example.org"],
        group: false)
      let order = TextWorkOrder(
        orderId: "once", workId: "opening", revision: 1, messageId: message,
        workDigest: sha256Hex("plan"), scope: .once, bot: "poppy", space: "personal",
        account: to.account, binding: to.binding, chat: to.chat, participants: to.participants,
        group: to.group, purpose: "Text the studio that we open at ten.", perRun: 1, perDay: 1,
        issuedAt: time, expiresAt: time + 3_600_000, epoch: 1, deviceId: it.workspace.deviceId,
        destinations: [to], timeZone: "America/New_York", total: 1)
      let card = TextWorkCard(ordered: true, order: order, state: .pending)
      await it.demo.daemon.turn {
        $0.beside = { _, path, _ in
          guard path == "/text-orders" else { return nil }
          return try JSONEncoder().encode(TextWorkList(orders: [card]))
        }
      }
      it.workspace.textOrders.signingEnabled = true
      try await it.workspace.refreshTextOrders()
      try #require(it.workspace.textOrders.needsReview(card))

      let face = BotFace(slug: "poppy", name: "Poppy")
      let pages = talks.map { talk in
        PageWindow(
          ThreadScreen(
            talk, bot: face, state: .idle, threads: [], stage: it.stage, workspace: it.workspace,
            openThread: { _ in }, openBot: {}))
      }
      try await eventually("its own talk offers the signature") {
        pages[0].find("text_order.review") != nil
      }
      #expect(pages[1].find("text_order.review") == nil)
    }

    @Test func aShortAttemptNeedsNoButton() {
      let page = PageWindow(AttemptWords(words: "One\nTwo\nThree\nFour"), width: 300)
      #expect(page.find("attempts.request") != nil)
      #expect(page.find("attempts.words") == nil)
    }

    @Test(arguments: [
      "One\nTwo\nThree\nFour\nFive\nSix\nSeven", String(repeating: "Studio ", count: 60),
    ])
    func theOwnerCanExpandAndCollapseAnAttempt(_ words: String) async throws {
      let page = PageWindow(AttemptWords(words: words), width: 300)
      func height() -> CGFloat { page.find("attempts.request")?.accessibilityFrame().height ?? 0 }
      try await eventually("Show all is available") {
        page.find("attempts.words")?.isAccessibilityEnabled() == true
      }
      let preview = height()
      try #require(preview > 0)
      let show = try #require(page.find("attempts.words"))
      try #require(show.accessibilityPerformPress())
      try await eventually("the whole request is visible") { height() > preview }
      let hide = try #require(page.find("attempts.words"))
      try #require(hide.accessibilityPerformPress())
      try await eventually("the preview is back") { height() == preview }
    }
  #endif

  @Test func everyWayAndEveryKindHasWords() {
    let ways = RequestWay.known.map(LockWords.way)
    #expect(Set(ways).count == ways.count)
    let kinds = Attempt.Kind.known.map(LockWords.title)
    #expect(Set(kinds).count == kinds.count)
    #expect(LockWords.idles(with: 20) == [5, 15, 20, 30, 60, 240])
  }
}

#if os(macOS)
  import CryptoKit
  import Foundation
  import Synchronization
  import Testing
  import XinuPlatform
  import XinuProtocol
  import XinuSecurity
  import XinuSigning
  import XinuStore
  import XinuVerify

  @testable import XinuSync

  /// The command that starts a server, such as `node daemon/test/support/mac-server.ts`. It takes `--data`,
  /// finds a free port, and prints a pairing code for each line `pair` on its input.
  private let command = ProcessInfo.processInfo.environment["XINU_SERVER"]?
    .split(separator: " ").map(String.init)

  /// The client over real HTTP and WebSockets, against a server in another process.
  @MainActor @Suite(.enabled(if: command != nil, "needs the daemon; runs on GitHub's Mac"))
  struct AgainstAServer {
    @Test func itPairsAndNothingIsLostOrDoubled() async throws {
      let server = try Server()
      defer { server.stop() }
      let cuts = Cuts()
      let app = App(cuts)
      let workspace = try await app.pair(.first, try await server.code())
      let talk = try await workspace.newThread(bot: "primary", space: "work").id
      await workspace.pauseSync()
      await workspace.resumeSync()
      let sent = (0..<30).map { "message \($0)" }
      for (n, text) in sent.enumerated() {
        if n % 3 == 0 { cuts.loseAnswer() }
        if n % 7 == 0 { cuts.closeAll() }
        try await workspace.send([.text(TextBlock(text: text, inputKind: .typed))], in: talk)
      }
      try await soon("all of it is there, once and in order") {
        let waiting = try await workspace.store.outbox()
        return try await workspace.texts(talk, of: .owner) == sent && waiting.isEmpty
          && !cuts.isBusy
      }
      // The last answer may have been lost while its message came back over the stream. That cut is over first, for what
      // has no place in the outbox is refused without a link.
      await workspace.pauseSync()
      await workspace.resumeSync()
      try await soon("live") { await workspace.engine.isLive }
      cuts.loseAnswer()
      let other = try await workspace.newThread(bot: "primary", space: "work").id
      let page: SyncPage = try await workspace.engine.daemon.get("/sync?after=0&epoch=1")
      #expect(page.events.compactMap(\.madeThread) == [talk, other])
      await workspace.close()
    }

    @Test func filesAndTheOwnersStateArriveOnASecondDevice() async throws {
      let server = try Server()
      defer { server.stop() }
      let folder = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString)
      defer { try? FileManager.default.removeItem(at: folder) }
      let first = try await App(Cuts(), mirror: FolderVault(folder: folder))
        .pair(.first, try await server.code())
      let talk = try await first.newThread(bot: "primary", space: "work").id
      let data = invented(bytes: 3_000_000)
      let file = try await first.attach(data, name: "film.mov", mediaType: "video/quicktime")
      try await first.send([.attachment(file)], in: talk)
      await first.ownerState.type(unsent("half a thought"), in: talk)
      let cuts = Cuts()
      let second = try await App(cuts).pair(.first, try await server.code())
      try await soon("the message") {
        try await !second.store.thread(talk, limit: 10).messages.isEmpty
      }
      // The file breaks off twice on its way, and the daemon gives the rest.
      cuts.breakFiles(after: [1_000_000, 700_000])
      #expect(try await second.blob(file.blob) == data)
      #expect(cuts.nextBreak() == nil)
      try await soon("the unsent text") {
        try await second.store.composer(talk).text.text == "half a thought"
      }
      await first.close()
      await second.close()
    }

    @Test func twelveFilesOverABadLineAreOneMessage() async throws {
      let server = try Server()
      defer { server.stop() }
      let folder = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString)
      defer { try? FileManager.default.removeItem(at: folder) }
      let cuts = Cuts()
      let first = try await App(cuts, mirror: FolderVault(folder: folder))
        .pair(.first, try await server.code())
      let talk = try await first.newThread(bot: "primary", space: "work").id
      var blocks: [MessageBlock] = []
      var contents: [Data] = []
      for number in 0..<12 {
        let data = Data("file \(number) ".utf8) + Data(repeating: UInt8(number), count: 300_000)
        contents.append(data)
        blocks.append(
          .attachment(
            try await first.attach(data, name: "\(number).pdf", mediaType: "application/pdf")))
      }
      for _ in 0..<5 { cuts.loseAnswer() }
      try await first.send(blocks, in: talk)
      cuts.closeAll()
      try await soon("nothing waits") { try await first.store.outbox().isEmpty }
      #expect(!cuts.isLost(), "each lost answer was met")

      let second = try await App(Cuts()).pair(.first, try await server.code())
      func arrived() async throws -> [[MessageBlock]] {
        try await second.store.thread(talk, limit: 50).messages
          .filter { $0.role == .owner }.map(\.blocks)
      }
      try await soon("one message with all of them") { try await arrived() == [blocks] }
      for (block, data) in zip(blocks, contents) {
        guard case .attachment(let file) = block else { continue }
        #expect(try await second.blob(file.blob) == data)
      }
      await first.close()
      await second.close()
    }

    /// The process of the app is killed when three of five parts are up. The next one brings the other two.
    @Test func aKillBetweenThePartsOfALargeFileCostsNothing() async throws {
      let server = try Server()
      defer { server.stop() }
      let folder = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString)
      defer { try? FileManager.default.removeItem(at: folder) }
      let code = try await server.code()
      await #expect(processExitsWith: .signal(SIGKILL)) {
        [path = folder.path as String, code = code as String] in
        try await sendUntilKilled(URL(filePath: path), code)
      }

      let cuts = Cuts()
      let kept = try JSONDecoder().decode(
        KeptPairing.self, from: Data(contentsOf: folder.appending(path: "pairing")))
      let app = try App(cuts, mirror: FolderVault(folder: folder), as: kept)
      await app.client.start()
      guard case .open(let first) = app.client.phase else { throw CancellationError() }
      try await soon("nothing waits") { try await first.store.outbox().isEmpty }
      let sha = sha256Hex(largeFile)
      #expect(cuts.brought.count == 2)
      #expect(cuts.brought.allSatisfy { $0.hasPrefix(sha + "-") }, "parts, and not the file")

      let second = try await App(Cuts()).pair(.first, try await server.code())
      try await soon("one message") {
        try await second.store.thread(kept.talk, limit: 50).messages.filter { $0.role == .owner }
          .map(\.blocks.count) == [1]
      }
      #expect(try await second.blob(sha) == largeFile)
      await first.close()
      await second.close()
    }

    /// The real policy asks, and takes a permission only for what it offered: "for this task" names the task (rule 15).
    @Test(arguments: [ApprovalDecision.once, .task, .always])
    func aPermissionIsTakenAsItWasOffered(decision: ApprovalDecision) async throws {
      let server = try Server(asks: true)
      defer { server.stop() }
      let workspace = try await App(Cuts()).pair(.first, try await server.code())
      let talk = try await workspace.newThread(bot: "primary", space: "personal").id
      func ask() async throws {
        try await workspace.send([.text(TextBlock(text: "post it", inputKind: .typed))], in: talk)
      }
      func content() async throws -> ThreadContent { try await workspace.store.thread(talk) }

      try await ask()
      try await soon("it asks") { try await content().cards.contains { $0.kind == "approval" } }
      let card = try #require(try await content().cards.first { $0.kind == "approval" })
      let approval = try verify(card)
      #expect(
        approval.choices.contains(decision), "\(approval.rule), on the floor: \(approval.floor)")
      try await workspace.decide(
        approval, decision, reason: "Post it", thread: talk, card: card.id)
      try await soon("it was done") {
        let now = try await content()
        let waiting = try await workspace.store.outbox()
        return now.cards.allSatisfy { $0.state == .resolved } && waiting.isEmpty
          && now.actions[approval.actionId] == .confirmed && now.run?.state == .succeeded
      }
      let first = try await content().run?.id

      // The next message is another task. Only a standing permission reaches it.
      try await ask()
      try await soon("it is done, or it asks again") {
        let now = try await content()
        let open = now.cards.count { $0.kind == "approval" && $0.state == .open }
        guard decision == .always else { return open == 1 }
        return now.cards.count == 1 && now.run?.id != first && now.run?.state == .succeeded
      }
      await workspace.close()
    }

    /// The real daemon makes it, and a device that comes later reads there what was said before.
    @Test func aNewThreadGoesOnFromAMessage() async throws {
      let server = try Server(asks: true)
      defer { server.stop() }
      let workspace = try await App(Cuts()).pair(.first, try await server.code())
      let old = try await workspace.newThread(bot: "primary", space: "personal").id
      func say(_ text: String, in thread: ThreadId) async throws {
        try await workspace.send([.text(TextBlock(text: text, inputKind: .typed))], in: thread)
      }
      try await say("post it", in: old)
      // It asks, so the bot has read the message.
      try await soon("it asks") { try await !workspace.store.thread(old).cards.isEmpty }
      let message = try #require(
        try await workspace.store.thread(old).messages.first { $0.role == .owner })
      let new = try await workspace.newThread(bot: "primary", space: "personal", from: message.id)
      #expect(new.forkedFrom?.threadId == old && new.forkedFrom?.messageId == message.id)
      try await say("and this", in: new.id)
      func shown(_ workspace: Workspace) async throws -> [MessageId] {
        try await workspace.store.thread(new.id).all.filter { $0.role == .owner }.map(\.id)
      }
      try await soon("both are there") {
        let waiting = try await workspace.store.outbox()
        return try await shown(workspace).count == 2 && waiting.isEmpty
      }
      #expect(try await shown(workspace).first == message.id)

      let second = try await App(Cuts()).pair(.first, try await server.code())
      try await soon("live") { await second.engine.isLive }
      for _ in 0..<20 {
        guard let thread = try await second.store.thread(new.id).older else { break }
        _ = try await second.older(thread, before: try await second.store.firstSeq(of: thread))
      }
      #expect(try await second.store.thread(new.id).older == nil)
      #expect(try await shown(second) == shown(workspace))
      await second.close()
      await workspace.close()
    }

    /// Taken back in Rules, it holds for the very next message: the real policy asks again.
    @Test(arguments: [false, true])
    func aPermissionThatIsTakenBackHoldsNoMore(afterUpdate: Bool) async throws {
      let server = try Server(asks: true)
      defer { server.stop() }
      let workspace = try await App(Cuts()).pair(.first, try await server.code())
      let talk = try await workspace.newThread(bot: "primary", space: "personal").id
      func ask() async throws -> CardRecord {
        try await workspace.send([.text(TextBlock(text: "post it", inputKind: .typed))], in: talk)
        func open() async throws -> CardRecord? {
          try await workspace.store.thread(talk).cards.first {
            $0.kind == "approval" && $0.state == .open
          }
        }
        try await soon("it asks") { try await open() != nil }
        return try #require(try await open())
      }
      let card = try await ask()
      try await workspace.decide(
        verify(card), .always, reason: "Post it", thread: talk, card: card.id)
      try await soon("it stands") {
        try await workspace.readPermissions()
        return workspace.permissions?.grants.count == 1
      }
      let grant = try #require(workspace.permissions?.grants.first)
      if afterUpdate { await workspace.pauseSync() }
      try await workspace.takeBack(grant.id)
      if afterUpdate {
        // Reproduce the body left on the device by the old app while the Mac was away.
        let pending = try #require(
          try await workspace.store.outbox().first { $0.mutation.kind == .revoke })
        try #require(pending.state == .queued)
        var body = pending.mutation.body
        body["composerRev"] = .null
        try await workspace.store.shorten(pending.id, to: body)
        await workspace.resumeSync()
      }
      try await soon("the Mac has heard it") {
        guard workspace.link.isLive else { return false }
        try await workspace.readPermissions()
        return workspace.takenBack.isEmpty && workspace.permissions?.grants.isEmpty == true
      }
      let left = try await workspace.store.outbox().map {
        "\($0.mutation.kind) \($0.state) \($0.lastError?.rawValue ?? "")"
      }
      #expect(left.isEmpty)
      #expect(workspace.permissions?.grants.map(\.state) == [])
      #expect(workspace.link.isLive)
      #expect(try await ask().id != card.id)
      await workspace.close()
    }

    /// Forgotten from its talk, a message can come back, by the call that the page and the notice use. Memory keeps a
    /// message together with what the bot answered, so this server has a model.
    @Test func aMessageIsForgottenAndComesBack() async throws {
      let server = try Server(asks: true)
      defer { server.stop() }
      let workspace = try await App(Cuts()).pair(.first, try await server.code())
      let talk = try await workspace.newThread(bot: "primary", space: "personal").id
      try await workspace.send(
        [.text(TextBlock(text: "The key is under the pot", inputKind: .typed))], in: talk)
      try await soon("it asks") { try await !workspace.store.thread(talk).cards.isEmpty }
      let card = try #require(try await workspace.store.thread(talk).cards.first)
      try await workspace.decide(
        verify(card), .once, reason: "Post it", thread: talk, card: card.id)
      try await soon("it has answered") {
        try await workspace.store.thread(talk).run?.state == .succeeded
      }
      let message = try #require(
        try await workspace.store.thread(talk).messages.first { $0.role == .owner })
      func forget(_ body: JSONObject) async throws -> TombstoneAnswer {
        try await workspace.now(
          Mutation(kind: .other, route: "POST /memory/forget", body: body),
          reading: TombstoneAnswer.self)
      }
      func found() async throws -> Int {
        let answer: JSONValue = try await workspace.load("/memory/search?space=personal&q=pot")
        guard case .object(let fields) = answer, case .array(let said)? = fields["said"] else {
          return 0
        }
        return said.count
      }
      try await soon("it is found") { try await found() == 1 }
      let gone = try await forget(["refs": .array([.string(message.id)])])
      try await soon("it is found no more") { try await found() == 0 }
      _ = try await forget(["undo": .string(gone.tombstoneId)])
      try await soon("it is found again") { try await found() == 1 }
      await workspace.close()
    }

    /// The whole way of the page "New bot": a starter, the wish, the signature, a talk, and its first answer.
    @Test func aNewBotIsSignedAndAnswers() async throws {
      let server = try Server(asks: true)
      defer { server.stop() }
      let workspace = try await App(Cuts()).pair(.first, try await server.code())
      let offer: StartersAnswer = try await workspace.load("/starters")
      let travel = try #require(offer.starters.first { $0.slug == "travel" })
      let made = try await workspace.ask(
        for: BotWish(
          name: "Trips", job: "Find quiet hotels.", starter: travel.slug,
          look: NewBotLook(shape: travel.look.shape, colour: travel.look.colour),
          spaces: ["personal"]))
      // The app reads the words of the sheet out of the text that this daemon wrote.
      let read = try #require(NewBotText(made.proposal.diff))
      #expect(read.slug == made.slug && read.name == "Trips" && read.spaces == ["personal"])
      #expect(read.job.contains("Find quiet hotels.") && read.tools.contains("mail"))
      #expect(read.shape == travel.look.shape && read.colour == travel.look.colour)
      #expect(read.routines.count == 2 && read.brings.isEmpty)
      #expect(try await workspace.suggestion(made.proposal.id) == made.proposal)
      let counts = try await workspace.submit(made.proposal.yes, reason: "Make this bot")
      #expect(counts)
      let talk = try await workspace.newThread(bot: made.slug, space: "personal").id
      try await soon("it is in the list") {
        var lists = workspace.store.observeRoster().makeAsyncIterator()
        return await lists.next()?.bots.contains { $0.name == "Trips" } == true
      }
      try await workspace.send([.text(TextBlock(text: "Hello", inputKind: .typed))], in: talk)
      try await soon("it answers") { try await !workspace.texts(talk, of: .bot).isEmpty }
      await workspace.close()
    }

    @Test func aNewFaceMeansNewKeysAndTheOldDeviceEnds() async throws {
      let server = try Server()
      defer { server.stop() }
      let app = App(Cuts())
      let first = try await app.pair(.first, try await server.code())
      app.vault.state.withLock { $0.changeFaces() }
      let second = try await app.pair(.newKeys, try await server.code())
      #expect(second.canApprove && second.deviceId != first.deviceId)
      try await soon("the old device is revoked") {
        let devices: DevicesAnswer = try await second.engine.daemon.get("/devices")
        return devices.devices.first { $0.id == first.deviceId }?.state == .revoked
          && devices.devices.first { $0.id == second.deviceId }?.canApprove == true
      }
      await second.close()
    }

    /// The real daemon signs which side is too old. What the owner wrote waits, and Stop and Deny go out (R-334).
    @Test(arguments: [LinkState.TooOld.app, .daemon])
    func whatWasWrittenWaitsForTheUpdate(side: LinkState.TooOld) async throws {
      let server = try Server()
      defer { server.stop() }
      let cuts = Cuts()
      let workspace = try await App(cuts).pair(.first, try await server.code())
      let talk = try await workspace.newThread(bot: "primary", space: "work").id
      let foreign = side == .app ? ProtocolRange(min: 0, max: 0) : ProtocolRange(min: 2, max: 3)
      cuts.greet(as: foreign)
      cuts.closeAll()
      try await soon("it says which side") { workspace.link == .tooOld(side) }
      try await workspace.send([.text(TextBlock(text: "waits", inputKind: .typed))], in: talk)
      try await workspace.deny("act_none", expiresAt: nil, thread: talk, card: nil)
      try await soon("the denial has its answer") {
        try await workspace.store.outbox().filter { $0.state == .queued }.map(\.mutation.kind) == [
          .message
        ]
      }
      cuts.greet(as: nil)
      await workspace.retry()
      try await soon("sent") { try await workspace.texts(talk, of: .owner) == ["waits"] }
      await workspace.close()
    }

    @Test(arguments: [
      (ProtocolRange(min: 0, max: 0), ErrorCode.clientTooOld),
      (ProtocolRange(min: 2, max: 3), .daemonTooOld),
    ])
    func theStreamIsRefusedWithItsReason(range: ProtocolRange, code: ErrorCode) async throws {
      let server = try Server()
      defer { server.stop() }
      let workspace = try await App(Cuts()).pair(.first, try await server.code())
      let socket = try await workspace.engine.daemon.stream(epoch: 1, after: 0, speaking: range)
      let body = try JSONDecoder().decode(
        ErrorBody.self, from: Data(try await socket.receive().utf8))
      #expect(body.code == code)
      await #expect(throws: TransportError.closed(4426)) { try await socket.receive() }
      await workspace.close()
    }

    /// A lamp is added by its code, switched, and told as on when it has said so itself: from this client through the
    /// real server and its program for the house to a simulated lamp, and back.
    @Test(.timeLimit(.minutes(5))) func aTapReachesTheLampAndItsOwnWordComesBack() async throws {
      let server = try Server()
      defer { server.stop() }
      let cuts = Cuts()
      let workspace = try await App(cuts).pair(.first, try await server.code())
      let other = try await App(Cuts()).pair(.first, try await server.code())
      let lampCode = try await server.house()
      var added: HousePairAnswer?
      try await soon("the lamp is added") {
        added = try await workspace.pair(candidate: nil, code: lampCode)
        return added?.state == .added
      }
      let lamp = try #require(try await workspace.readHouse().parts.first)
      #expect(lamp.name == "Desk lamp")

      // The other phone asks for nothing: it hears the lamp's own word over its stream.
      let heard = Mutex<[HouseState]>([])
      let news = other.house.news
      let listening = Task {
        for await case .now(let now, _) in news {
          heard.withLock { $0 += now.parts.flatMap(\.state).filter { $0.ability == .power } }
        }
      }
      defer { listening.cancel() }
      let answer = try await workspace.act(
        lamp.id, HouseSetting(ability: .power, value: .string("on")))
      #expect(answer.outcomes.map(\.result) == [.confirmed])
      try await soon("the other phone hears the lamp") {
        // "Assumed" is what was asked for. Any other source is the lamp's own word.
        heard.withLock { $0.last?.value == .string("on") && $0.last?.source != .assumed }
      }

      // Coming back after a cut, it knows how the house is without asking any device.
      cuts.closeAll()
      try await soon("it is back") { cuts.hasLine && workspace.link.isLive }
      let back = ContinuousClock.now
      #expect(try await workspace.readHouse().parts.first?.name == "Desk lamp")
      #expect(ContinuousClock.now - back < .seconds(2))
      await workspace.close()
      await other.close()
    }

    /// A lock through the real server: it locks, it jams, it says yes and stays open, and an answer comes late. What the
    /// phone is told each time is enough to say how the door is, and never says "locked" when it is not.
    @Test(.timeLimit(.minutes(5))) func aLockSaysWhatItDidAndWhatItDidNot() async throws {
      let server = try Server()
      defer { server.stop() }
      let cuts = Cuts()
      let workspace = try await App(cuts).pair(.first, try await server.code())
      _ = try await server.house()
      let code = try await server.door()
      try await soon("the lock is added", within: .seconds(60)) {
        try await workspace.pair(candidate: nil, code: code).state == .added
      }
      let door = try #require(
        try await workspace.readHouse().parts.first { $0.kind == .lock }?.id)
      let heard = Mutex<[(part: HousePartNow, at: Millis)]>([])
      let news = workspace.house.news
      let listening = Task {
        for await case .now(let now, let at) in news {
          let parts = now.parts.filter { $0.id == door }.map { ($0, at ?? 0) }
          heard.withLock { $0 += parts }
        }
      }
      defer { listening.cancel() }
      func says(_ word: String) -> Bool {
        heard.withLock { heard in
          guard let last = heard.last?.part else { return false }
          return last.reach == .ok && last.asked == nil && last.state.last?.value == .string(word)
        }
      }
      let lock = HouseSetting(ability: .lock, value: .string("locked"))

      #expect(try await workspace.act(door, lock).outcomes.map(\.result) == [.confirmed])
      try await soon("locked") { says("locked") }

      // Somebody opens it, and only then the answer to "lock" arrives. Its time says which of the two is the later.
      try await server.door("opens")
      try await soon("open") { says("unlocked") }
      cuts.holdAnswers(true)
      let late = Task { try await workspace.act(door, lock) }
      try await soon("locked again") { says("locked") }
      try await server.door("opens")
      try await soon("open again") { says("unlocked") }
      cuts.holdAnswers(false)
      let answer = try #require(try await late.value.outcomes.first)
      #expect(answer.result == .confirmed)
      #expect(answer.at < heard.withLock { $0.last?.at ?? 0 })

      try await server.door("sticks")
      let jammed = try #require(try await workspace.act(door, lock).outcomes.first)
      #expect(jammed.result == .failed && jammed.words?.contains("jammed") == true)
      try await soon("jammed") { says("jammed") }

      // It says yes and does nothing. The link breaks meanwhile, and the house tells the rest to who comes back.
      try await server.door("opens")
      try await soon("open once more") { says("unlocked") }
      try await server.door("stays")
      #expect(
        try await workspace.act(door, lock).outcomes.map(\.result.rawValue) == ["sent"])
      cuts.closeAll()
      try await soon("it is back") { cuts.hasLine && workspace.link.isLive }
      let under = try await workspace.readHouse().parts.first { $0.id == door }
      #expect(under?.asked == lock && under?.state.last?.value == .string("unlocked"))
      try await soon("nobody knows", within: .seconds(60)) {
        heard.withLock { $0.last?.part.reach == .unconfirmed }
      }
      #expect(
        try await workspace.readHouse().parts.first { $0.id == door }?.reach == .unconfirmed)
      let checked = try await workspace.check(door)
      #expect(checked.part.reach == .ok && checked.part.state.last?.value == .string("unlocked"))
      try await soon("the stream says the same") { says("unlocked") }
      await workspace.close()
    }

    /// The hello is signed, a picture comes as bytes, the approval key takes the computer, and each input has its answer.
    @Test(.timeLimit(.minutes(2))) func aComputerIsWatchedTakenAndGivenBack() async throws {
      let server = try Server(asks: true)
      defer { server.stop() }
      let workspace = try await App(Cuts()).pair(.first, try await server.code())
      let computer = try #require(try await workspace.computers().first).id
      let line = try await workspace.watch(computer)
      func heard<T>(_ find: (ComputerWord) -> T?) async throws -> T {
        while true { if let found = find(try await line.next()) { return found } }
      }
      func control(_ isRight: (ControlState) -> Bool) async throws -> ControlState {
        try await heard {
          if case .control(let word) = $0.tell, isRight(word.control) { word.control } else { nil }
        }
      }
      let first = try await control { _ in true }
      try await line.send(.want(ComputerWant(maxEdge: 640, fps: 5, kbps: 4000)))
      let picture = try await heard { word in word.picture }
      #expect(picture == Data("picture".utf8))

      let body = OwnerTakeover(
        expiresAt: 0, epoch: 0, deviceId: "", nonce: "", computer: computer, takeId: "take-1",
        gen: first.gen, resumeHash: TakeSecret().hash, force: false, scope: .full, record: false)
      let owner = try await workspace.signTake(body, reason: "Take over") { true }
      try await line.send(.take(ComputerTake(owner: owner)))
      let mine = try await control { $0.holder == .owner }
      #expect(mine.takeId == "take-1" && mine.deviceId == workspace.deviceId)
      let batch = InputBatch(
        gen: mine.gen, takeId: "take-1", seq: 1, frame: 1, events: [.text(InputText(text: "Sam"))])
      try await line.send(.input(ComputerInput(batch: batch)))
      let answer = try await heard {
        if case .inputAnswer(let word) = $0.tell { word.answer } else { nil }
      }
      #expect(answer == InputAnswer(applied: 1, refused: []))
      try await line.send(.handBack(ComputerHandBack()))
      #expect(try await control { $0.holder != .owner }.gen > mine.gen)
      line.close()
      await workspace.close()
    }

    /// The other devices learn of a new one, and each of them can end it.
    @Test func aNewDeviceIsToldToTheOthersAndCanBeEnded() async throws {
      let server = try Server()
      defer { server.stop() }
      let first = try await App(Cuts()).pair(.first, try await server.code())
      let second = try await App(Cuts()).pair(.first, try await server.code())
      func told(_ workspace: Workspace) async throws -> [DeviceId] {
        let page: SyncPage = try await workspace.engine.daemon.get("/sync?after=0&epoch=1")
        return page.events.compactMap {
          if case .deviceEnrolled(let new) = $0.payload { new.device.id } else { nil }
        }
      }
      #expect(try await told(first).contains(second.deviceId))
      #expect(try await !told(second).contains(second.deviceId))
      try await first.now(
        Mutation(kind: .other, route: "POST /devices/\(second.deviceId)/revoke"))
      try await soon("it is ended") { second.link == .revoked }
      await first.close()
      await second.close()
    }

    /// Leaving the rules as they are asks for no signature, so a device that cannot approve may do it.
    @Test func aChangeOfTheRulesIsPutAwayWithoutAnApprovalKey() async throws {
      let server = try Server()
      defer { server.stop() }
      let app = App(Cuts())
      let workspace = try await app.pair(.first, try await server.code())
      // Another face ends the approval key and leaves the device its own.
      app.vault.state.withLock { $0.changeFaces() }
      await workspace.pauseSync()
      await workspace.resumeSync()
      // What the screen shows is a moment behind, and from before the pause it still says "live".
      try await soon("live") { await workspace.engine.isLive }
      #expect(!workspace.canApprove)
      let answer = try await workspace.now(
        Mutation(
          kind: .other, route: "POST /policy/pending",
          body: [
            "items": .array([
              .object([
                "kind": .string("thing_setting"), "key": .string("undo_seconds"),
                "value": .integer(20),
              ])
            ])
          ]))
      let change: PolicyPendingAnswer = try #require(Lenient.decode(answer))
      try await workspace.decline(change: change.pendingId)
      let refused = await #expect(throws: DaemonError.self) {
        try await workspace.decline(change: change.pendingId)
      }
      guard case .refused(let body) = refused else {
        Issue.record("not refused: \(String(describing: refused))")
        return
      }
      #expect(body.code == .conflict)
      await workspace.close()
    }
  }

  extension AgainstAServer {
    /// The choice of full access as the app makes it: its text is what gets signed, one signature turns it on, and one
    /// tap takes it back.
    @Test func fullAccessIsSignedAndTakenBack() async throws {
      let server = try Server()
      defer { server.stop() }
      let workspace = try await App(Cuts()).pair(.first, try await server.code())
      let list = try #require(try await workspace.rules().fullAccess?.manifest)
      let on = JSONValue.object(["choice": .string("on"), "manifest": .string(list)])
      func holds() async throws -> [String: JSONValue] {
        let items = try await workspace.rules().items.filter(\.counts)
        return Dictionary(items.map { ($0.key, $0.value) }) { $1 }
      }

      let asked = try await workspace.change(settings: [
        ("full_access", on), ("send.known", .string("send")),
      ])
      #expect(asked.inForce != true)
      let waiting = try #require(
        try await workspace.rules().pending.first { $0.pendingId == asked.pendingId })
      #expect(waiting.diff == asked.diff && sha256Hex(waiting.diff) == asked.diffDigest)
      #expect(waiting.policyVersion == asked.policyVersion)
      #expect(waiting.diff.contains("Full access for every bot"))
      #expect(try await holds()["full_access"] == nil)

      try await workspace.submit(
        .policy(
          OwnerPolicy(
            expiresAt: 0, epoch: 0, deviceId: "", nonce: "", pendingId: asked.pendingId,
            diffDigest: asked.diffDigest, policyVersion: asked.policyVersion)),
        reason: "Turn on full access")
      #expect(try await holds()["full_access"] == on)
      #expect(try await holds()["send.known"] == .string("send"))

      let back = try await workspace.change(settings: [("full_access", .string("ask_first"))])
      #expect(back.inForce == true)
      #expect(try await holds()["full_access"] == .string("ask_first"))
      await workspace.close()
    }
  }

  /// Goes in five parts.
  private let largeFile = invented(bytes: 24_000_000)

  /// No two parts are alike. Made in blocks: byte by byte takes seconds on the main thread, and all apps of the tests
  /// stand still for them.
  private func invented(bytes: Int) -> Data {
    let block = Data((0..<10_000).map { UInt8(truncatingIfNeeded: $0 &* 31 &+ $0 >> 9) })
    return (0..<bytes / block.count).reduce(into: Data(capacity: bytes)) { data, number in
      data += withUnsafeBytes(of: number.littleEndian) { Data($0) } + block.dropFirst(8)
    }
  }

  /// What the Keychain holds of a real app.
  private struct KeptPairing: Codable {
    let identity: Identity
    let deviceKey: Data
    let talk: ThreadId
  }

  /// The life of an app in a process of its own, which ends as the system ends one: without a word.
  @MainActor
  private func sendUntilKilled(_ folder: URL, _ code: String) async throws {
    let cuts = Cuts(killAfter: 3)
    let app = App(cuts, mirror: FolderVault(folder: folder))
    let workspace = try await app.pair(.first, code)
    let talk = try await workspace.newThread(bot: "primary", space: "work").id
    let identity = try #require(try app.identities.identity())
    let key = try #require(app.vault.state.withLock { $0.device[identity.keys] })
    try JSONEncoder()
      .encode(KeptPairing(identity: identity, deviceKey: key.rawRepresentation, talk: talk))
      .write(to: folder.appending(path: "pairing"))
    let file = try await workspace.attach(
      largeFile, name: "large.pdf", mediaType: "application/pdf")
    try await workspace.send([.attachment(file)], in: talk)
    try await Task.sleep(for: .seconds(60))
  }

  extension EventFrame {
    fileprivate var madeThread: ThreadId? {
      if case .threadCreated = payload { threadId } else { nil }
    }
  }

  @MainActor
  private func soon(
    _ what: Comment, _ location: SourceLocation = #_sourceLocation,
    within time: Duration = .seconds(15), _ holds: () async throws -> Bool
  ) async throws {
    let end = ContinuousClock.now + time
    var fault: (any Error)?
    while ContinuousClock.now < end {
      do {
        if try await holds() { return }
        fault = nil
      } catch { fault = error }
      try await Task.sleep(for: .milliseconds(50))
    }
    Issue.record(fault.map { "\(what.rawValue): \($0)" } ?? what, sourceLocation: location)
  }

  @MainActor
  private struct App {
    let vault = SoftwareVault()
    let identities: MemoryIdentityStore
    let client: Client

    /// The app of a pairing that was made in another process.
    init(_ cuts: Cuts, mirror: any MirrorVault, as kept: KeptPairing) throws {
      self.init(cuts, mirror: mirror, identity: kept.identity)
      let key = try P256.Signing.PrivateKey(rawRepresentation: kept.deviceKey)
      vault.state.withLock { $0.device[kept.identity.keys] = key }
    }

    init(_ cuts: Cuts, mirror: any MirrorVault = MemoryVault(), identity: Identity? = nil) {
      identities = MemoryIdentityStore(identity)
      client = Client(
        platform: Platform(
          keys: vault, mirror: mirror, notifier: TestNotifier(), links: TestLinks(),
          session: TestSession()),
        identities: identities,
        transport: { place, _ in
          guard case .name(let host) = place else { return nil }
          return URLSessionTransport(host: host).map { Cutting(inner: $0, cuts: cuts) }
        })
    }

    func pair(_ reason: PairingReason, _ code: String) async throws -> Workspace {
      await client.start()
      client.beginPairing(reason)
      let pairing = try #require(client.pairing)
      await pairing.scanned(code, deviceName: "Test phone")
      await pairing.answer(match: true)
      try #require(pairing.step == .done)
      guard case .open(let workspace) = client.phase else { throw CancellationError() }
      try await soon("live") { workspace.link.isLive }
      return workspace
    }
  }

  private final class Server {
    private let process = Process()
    private let input = Pipe()
    private let folder = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString)
    private var lines: AsyncLineSequence<FileHandle.AsyncBytes>.AsyncIterator

    init(asks: Bool = false) throws {
      let command = try #require(command)
      let output = Pipe()
      process.executableURL = URL(filePath: "/usr/bin/env")
      process.arguments =
        command + ["--data", folder.path] + (asks ? ["--asks"] : [])
      process.standardInput = input
      process.standardOutput = output
      process.standardError = FileHandle.nullDevice
      lines = output.fileHandleForReading.bytes.lines.makeAsyncIterator()
      try process.run()
    }

    func code() async throws -> String { try await ask("pair") }

    /// Starts a simulated house beside the server and gives the code of its desk lamp.
    func house() async throws -> String { try await ask("house") }

    /// The code of its front door, or what happens at that door from now on.
    func door() async throws -> String { try await ask("door") }
    func door(_ word: String) async throws {
      #expect(try await ask("door \(word)") == "door\t\(word)")
    }

    private func ask(_ word: String) async throws -> String {
      try input.fileHandleForWriting.write(contentsOf: Data("\(word)\n".utf8))
      return try #require(await lines.next())
    }

    func stop() {
      process.terminate()
      process.waitUntilExit()
      try? FileManager.default.removeItem(at: folder)
    }
  }

  /// Loses answers, closes streams and greets as an app of another age, on request.
  private final class Cuts: Sendable {
    private struct State {
      var losses = 0
      var sockets: [any Socket] = []
      var range: ProtocolRange?
      var underWay = 0
      var holdsAnswers = false
      var breaks: [Int] = []
    }
    private let state = Mutex(State())
    private let names = Mutex<(brought: [String], noted: Int)>(([], 0))
    /// The process ends with this many parts up and noted, and no other on its way.
    private let killAfter: Int?

    init(killAfter: Int? = nil) { self.killAfter = killAfter }

    /// The names of the transfers that were asked for.
    var brought: [String] { names.withLock { $0.brought } }
    func bring(_ name: String) async throws {
      let count = names.withLock {
        $0.brought.append(name)
        return $0.brought.count
      }
      if let killAfter, count > killAfter { try await Task.sleep(for: .seconds(3600)) }
    }
    func note() {
      let count = names.withLock {
        $0.noted += 1
        return $0.noted
      }
      if count == killAfter { kill(getpid(), SIGKILL) }
    }

    /// A request has no answer yet.
    var isBusy: Bool { state.withLock { $0.underWay > 0 } }
    func begins() { state.withLock { $0.underWay += 1 } }
    func ends() { state.withLock { $0.underWay -= 1 } }

    /// The answers to what is asked arrive when this is off again.
    var holdsAnswers: Bool { state.withLock { $0.holdsAnswers } }
    func holdAnswers(_ holds: Bool) { state.withLock { $0.holdsAnswers = holds } }

    var range: ProtocolRange? { state.withLock { $0.range } }
    func greet(as range: ProtocolRange?) { state.withLock { $0.range = range } }
    /// The next files break off after so many bytes of what comes.
    func breakFiles(after sizes: [Int]) { state.withLock { $0.breaks = sizes } }
    func nextBreak() -> Int? {
      state.withLock { $0.breaks.isEmpty ? nil : $0.breaks.removeFirst() }
    }
    func loseAnswer() { state.withLock { $0.losses += 1 } }
    func closeAll() {
      let sockets = state.withLock { state in
        defer { state.sockets = [] }
        return state.sockets
      }
      for socket in sockets { socket.close() }
    }
    /// A line was opened since the last cut. The link alone still says "live" for a moment after one.
    var hasLine: Bool { state.withLock { !$0.sockets.isEmpty } }
    func add(_ socket: any Socket) { state.withLock { $0.sockets.append(socket) } }
    func isLost() -> Bool {
      state.withLock {
        guard $0.losses > 0 else { return false }
        $0.losses -= 1
        return true
      }
    }
  }

  private struct Cutting: Transport {
    let inner: any Transport
    let cuts: Cuts
    var path: PathState { inner.path }
    var pathChanges: AsyncStream<PathState> { inner.pathChanges }

    func send(_ request: WireRequest) async throws -> WireAnswer {
      cuts.begins()
      defer { cuts.ends() }
      var request = request
      if request.path.hasSuffix("/hello"), let range = cuts.range {
        let hello = try JSONDecoder().decode(HelloRequest.self, from: request.body.whole())
        request = WireRequest(
          method: request.method, path: request.path, headers: request.headers,
          body: try JSONEncoder().encode(HelloRequest(nonce: hello.nonce, protocol: range)))
      }
      let answer = try await inner.send(request)
      while request.method == "POST", cuts.holdsAnswers {
        try await Task.sleep(for: .milliseconds(10))
      }
      if request.method == "POST", !request.path.hasSuffix("/hello"), cuts.isLost() {
        throw TransportError.hostSilent
      }
      return answer
    }

    func upload(
      _ request: WireRequest, _ file: Store.OwnFile, name: String, nonce: String,
      share: @escaping @Sendable (Double) -> Void
    ) async throws -> (answer: WireAnswer, nonce: String) {
      try await cuts.bring(name)
      let answer = try await inner.upload(request, file, name: name, nonce: nonce, share: share)
      if cuts.isLost() { throw TransportError.hostSilent }
      return answer
    }
    func endUpload(_ name: String) async {
      await inner.endUpload(name)
      cuts.note()
    }
    func fetch(_ request: WireRequest, to file: BodyFile) async throws -> WireAnswer {
      guard let end = cuts.nextBreak() else { return try await inner.fetch(request, to: file) }
      let place = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString)
      defer { try? FileManager.default.removeItem(at: place) }
      let answer = try await inner.fetch(request, to: BodyFile(place))
      #expect(answer.status == (request.headers["Range"] == nil ? 200 : 206))
      file.begins(answer.status)
      try file.write(Data(contentsOf: place).prefix(end))
      throw TransportError.hostSilent
    }

    func open(_ request: WireRequest) async throws -> any Socket {
      let socket = try await inner.open(request)
      cuts.add(socket)
      return socket
    }
  }
#endif

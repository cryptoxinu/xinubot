import Foundation
import Testing
import XinuCards
import XinuCompat
import XinuDemo
import XinuProtocol
import XinuStore

@testable import XinuFeatures
@testable import XinuSync

@MainActor
func eventually(
  _ what: Comment, _ location: SourceLocation = #_sourceLocation,
  _ holds: () async throws -> Bool
) async throws {
  for _ in 0..<1500 {
    if try await holds() { return }
    try await Task.sleep(for: .milliseconds(5))
  }
  Issue.record(what, sourceLocation: location)
}

/// The whole app without its window, open and live.
@MainActor
func open(
  _ scenario: Demo.Scenario = .talks, session: TestSession = TestSession()
) async throws -> (demo: Demo, workspace: Workspace) {
  let demo = try await Demo(scenario, session: session, pace: .milliseconds(1))
  await demo.client.start()
  guard case .open(let workspace) = demo.client.phase else { throw CancellationError() }
  try await eventually("the link is live") { workspace.link.isLive }
  return (demo, workspace)
}

@Suite struct CompositionTests {
  private func change(_ text: String, _ range: NSRange, _ new: String, pasted: Bool = false)
    -> TextChange
  {
    TextChange(range: range, replacement: new, isPasted: pasted)
  }

  @Test func pastedWordsAreMarkedAndMoveAlong() {
    var ranges = Composition.apply(
      change("", NSRange(location: 0, length: 0), "from a mail", pasted: true), to: [])
    #expect(ranges == [TextSpan(start: 0, end: 11, kind: .pasted)])
    ranges = Composition.apply(change("", NSRange(location: 0, length: 0), "See: "), to: ranges)
    #expect(ranges == [TextSpan(start: 5, end: 16, kind: .pasted)])
    // Typing inside splits it: what is typed is the owner's own.
    ranges = Composition.apply(change("", NSRange(location: 9, length: 0), "XX"), to: ranges)
    #expect(
      ranges == [
        TextSpan(start: 5, end: 9, kind: .pasted), TextSpan(start: 11, end: 18, kind: .pasted),
      ])
    ranges = Composition.apply(change("", NSRange(location: 0, length: 18), ""), to: ranges)
    #expect(ranges.isEmpty)
  }

  /// The owner chooses between two texts, so each says what it holds.
  @Test func anotherTextNamesItsFiles() {
    let files = ["plan.pdf", "map.png"].map {
      AttachmentBlock(blob: "", name: $0, mediaType: "", size: 1, inputKind: "attached")
    }
    let onlyFiles = UnsentText(text: " ", ranges: [], attachments: files)
    #expect(Composition.offered(onlyFiles) == "plan.pdf, map.png")
    let both = UnsentText(text: "Look", ranges: [], attachments: files)
    #expect(Composition.offered(both) == "Look\nplan.pdf, map.png")
  }

  @Test func spacesAroundTheTextAreNotSent() {
    let (text, ranges) = Composition.trimmed(
      "  hello  ", [TextSpan(start: 0, end: 4, kind: .pasted)])
    #expect(text == "hello")
    #expect(ranges == [TextSpan(start: 0, end: 2, kind: .pasted)])
  }
}

@MainActor @Suite struct ThreadTests {
  private func running(_ model: ThreadModel) -> Task<Void, Never> { Task { await model.follow() } }

  @Test func aMessageStaysOneRowFromTapToStore() async throws {
    let (_, workspace) = try await open()
    let thread = try #require(try await first("poppy", workspace))
    let model = ThreadModel(thread, workspace: workspace)
    let follow = running(model)
    defer { follow.cancel() }
    try await eventually("loaded") { model.isLoaded }
    let before = model.items.count
    model.text = "Thank you"
    await model.send()
    #expect(model.text.isEmpty)
    var ids: Set<String> = []
    try await eventually("the answer is there") {
      for row in model.items.map(\.row).dropFirst(before) {
        switch row {
        case .waiting(let item): ids.insert(item.id)
        case .message(let message) where message.role == .owner: ids.insert(row.id)
        default: break
        }
      }
      return model.content.messages.contains {
        $0.role == .bot && $0.blocks.contains(.text(TextBlock(text: "Noted: Thank you")))
      }
    }
    #expect(ids.count == 1)
    #expect(model.items.map(\.row).count { if case .waiting = $0 { true } else { false } } == 0)
  }

  @Test func olderMessagesComeInOnePageAtATime() async throws {
    let (_, workspace) = try await open(.scene("long"))
    let thread = try #require(try await first("poppy", workspace))
    let model = ThreadModel(thread, workspace: workspace)
    let follow = running(model)
    defer { follow.cancel() }
    try await eventually("loaded") { model.isLoaded && !model.content.messages.isEmpty }
    let page = model.content.messages.count
    // The scroll view asks on every frame near the start.
    for _ in 1...5 { await model.loadOlder() }
    try await eventually("a page came in") { model.content.messages.count > page }
    #expect(model.content.messages.count == 2 * page)
    await model.loadOlder()
    try await eventually("the next one too") { model.content.messages.count == 3 * page }
  }

  @Test func textTypedAfterSendStays() async throws {
    let (demo, workspace) = try await open()
    let thread = try #require(try await first("poppy", workspace))
    let model = ThreadModel(thread, workspace: workspace)
    let follow = running(model)
    defer { follow.cancel() }
    try await eventually("loaded") { model.isLoaded }
    model.text = "First"
    await model.send()
    model.text = "Second"
    try await eventually("sent") {
      await demo.daemon.messages.contains { $0.role == .owner && $0.deviceId != nil }
    }
    let second = try JSONDecoder().decode(
      JSONValue.self, from: JSONEncoder().encode(typed("Second")))
    try await eventually("kept on the other side") {
      await demo.daemon.state["unsent:\(thread)"]?.value == second
    }
    #expect(model.text == "Second")
  }

  /// In a quiet talk nothing else changes, and what was said before still comes in.
  @Test func olderWordsComeWithoutAnotherChange() async throws {
    let (demo, workspace) = try await open()
    let thread = try #require(try await first("poppy", workspace))
    let start = Date(timeIntervalSinceNow: -200 * 60)
    for index in 0..<200 {
      let date = start + Double(index) * 60
      let id = await demo.daemon.id("msg", at: date)
      await demo.daemon.add(
        message: MessageRecord(
          id: id, threadId: thread, role: .bot, source: .bot,
          blocks: [.text(TextBlock(text: "Number \(index)"))], origin: .agent,
          createdAt: date.millis))
    }
    try await eventually("all of them are on this device") {
      try await workspace.store.thread(thread, limit: 1000).messages.count >= 200
    }
    let model = ThreadModel(thread, workspace: workspace)
    let follow = running(model)
    defer { follow.cancel() }
    try await eventually("loaded") { model.isLoaded }
    try await Task.sleep(for: .milliseconds(200))
    for pages in 2...3 {
      await model.loadOlder()
      try await eventually("page \(pages)") { model.content.messages.count == pages * 60 }
    }
  }

  /// So many messages of the bot, a second apart. The last one.
  private func say(
    _ count: Int, in thread: ThreadId, _ demo: Demo, ago: TimeInterval
  ) async throws -> MessageId {
    var last: MessageId?
    for index in 0..<count {
      let date = Date(timeIntervalSinceNow: Double(index) - ago)
      let id = await demo.daemon.id("msg", at: date)
      await demo.daemon.add(
        message: MessageRecord(
          id: id, threadId: thread, role: .bot, source: .bot,
          blocks: [.text(TextBlock(text: "Number \(index)"))], origin: .agent,
          createdAt: date.millis))
      last = id
    }
    return try #require(last)
  }

  /// What is said while the owner reads further up comes in at the end and takes nothing away above. An older page
  /// counts as one, and at the end of the talk all of it is let go again.
  @Test func newWordsLeaveTheStartOfThePageAlone() async throws {
    let (demo, workspace) = try await open()
    let thread = try #require(try await first("poppy", workspace))
    let before = try await say(200, in: thread, demo, ago: 2000)
    try await eventually("all of them are on this device") {
      try await workspace.store.thread(thread, limit: 1000).messages.contains { $0.id == before }
    }
    let model = ThreadModel(thread, workspace: workspace)
    let follow = running(model)
    defer { follow.cancel() }
    try await eventually("loaded") { model.isLoaded && model.content.messages.count == 60 }
    let start = try #require(model.content.all.first?.id)

    let last = try await say(70, in: thread, demo, ago: 1000)
    try await eventually("the new ones are there") { model.stored.contains(last) }
    #expect(model.content.all.first?.id == start && model.content.all.count == 130)
    #expect(model.page == 0)

    // Where the talk lies has to be noted before the list gets the page.
    var (heard, rows) = ([Int](), [Int]())
    model.pageComes = {
      heard.append($0)
      rows.append(model.items.count)
    }
    let shown = model.items.count
    await model.loadOlder()
    try await eventually("an older page") { model.content.all.count == 190 }
    #expect(model.stored.contains(start) && model.page == 1)
    #expect(heard == [1] && rows == [shown] && model.items.count > shown)

    let end = try await say(70, in: thread, demo, ago: 500)
    try await eventually("more new ones") { model.stored.contains(end) }
    #expect(model.content.all.count == 260 && model.page == 1)
    await model.readToTheEnd()
    try await eventually("back at the end the page is short again") {
      model.content.all.count == 60
    }
    #expect(model.stored.contains(end))
  }

  /// A page lies over the talk, and meanwhile more is said than one page has. The talk still begins where it did.
  @Test(arguments: [5, 70]) func whoeverComesBackFindsTheStartOfThePage(new: Int) async throws {
    let (demo, workspace) = try await open()
    let thread = try #require(try await first("poppy", workspace))
    let before = try await say(200, in: thread, demo, ago: 2000)
    let model = ThreadModel(thread, workspace: workspace)
    let away = running(model)
    defer { away.cancel() }
    try await eventually("loaded") {
      model.stored.contains(before) && model.content.messages.count >= 60
    }
    let start = try #require(model.content.all.first?.id)
    let count = model.content.all.count
    away.cancel()
    await away.value

    let last = try await say(new, in: thread, demo, ago: 1000)
    try await eventually("they are on this device") {
      try await workspace.store.thread(thread, limit: 1).messages.contains { $0.id == last }
    }
    let back = running(model)
    defer { back.cancel() }
    try await eventually("the new ones are there") { model.stored.contains(last) }
    #expect(model.content.all.first?.id == start && model.content.all.count == count + new)
    #expect(model.page == 0)
  }

  /// An older message takes the place of one that was deleted for good, and another height comes with it. Cards alone
  /// can come in above the first message too. Each time the line that is read has to be held.
  @Test func whateverChangesTheStartOfTheTalkCountsAsAPage() async throws {
    let (demo, workspace) = try await open()
    let thread = try #require(try await first("poppy", workspace))
    let before = try await say(200, in: thread, demo, ago: 2000)
    let model = ThreadModel(thread, workspace: workspace)
    let follow = running(model)
    defer { follow.cancel() }
    try await eventually("loaded") {
      model.stored.contains(before) && model.content.messages.count >= 60
    }
    var heard: [Int] = []
    model.pageComes = { heard.append($0) }
    let start = try #require(model.content.all.first?.id)
    await demo.daemon.append(
      .purgeApplied(PurgeApplied(n: 1, tombstoneId: "tmb_1", refs: [start], seqs: [])), in: nil)
    try await eventually("it is gone") { !model.stored.contains(start) }
    #expect(model.page == 1 && heard == [1])

    let whole = ThreadRecord(
      id: await demo.daemon.id("thr"), bot: "poppy", space: "personal", title: "Short",
      sessionNo: 1,
      labels: Labels(spaces: [], private: false, untrusted: false, privateSources: []),
      createdAt: Date().millis)
    await demo.daemon.add(thread: whole)
    let only = try await say(3, in: whole.id, demo, ago: 500)
    let short = ThreadModel(whole.id, workspace: workspace)
    let other = running(short)
    defer { other.cancel() }
    try await eventually("loaded") { short.stored.contains(only) && short.stored.count == 3 }
    let (first, page) = (short.content.all.first?.id, short.page)
    let card = await demo.daemon.id("crd", at: Date(timeIntervalSinceNow: -5000))
    await demo.daemon.add(
      card: CardRecord(
        id: card, threadId: whole.id, state: .open, createdBy: .engine,
        body: .notice(
          NoticeCard(code: "before", text: "Something from before.", actions: [.ack]))))
    try await eventually("the card is there") { short.items.first?.id == card }
    #expect(short.content.all.first?.id == first && short.page == page + 1)
  }

  /// After a snapshot, and with nothing but other events since its last message.
  @Test func aTalkWithoutANumberCanStillBeRead() async throws {
    let (demo, workspace) = try await open()
    let id = try #require(try await first("post", workspace))
    let model = ThreadModel(id, workspace: workspace)
    let task = running(model)
    defer { task.cancel() }
    await workspace.pauseSync()
    let said = await demo.daemon.id("msg")
    await demo.daemon.add(
      message: MessageRecord(
        id: said, threadId: id, role: .bot, source: .bot,
        blocks: [.text(TextBlock(text: "The last word"))], origin: .agent,
        createdAt: Int(Date().timeIntervalSince1970 * 1000)))
    let number = try #require(await demo.daemon.log.last?.seq)
    let talk = try #require(await demo.daemon.threads.first { $0.id == id })
    await demo.daemon.turn {
      for _ in 0..<150 {
        $0.append(.threadUpdated(ThreadChanged(thread: talk)), in: id)
      }
      $0.oldest = $0.log.last!.seq + 1
    }
    await workspace.resumeSync()
    try await eventually("it is here") { model.content.messages.last?.id == said }
    try await eventually("the Mac hears that it was read") {
      await model.readToTheEnd()
      return await demo.daemon.state["read:\(id)"]?.value
        == .object(["seq": .integer(Int64(number))])
    }
  }

  /// A snapshot names no card that is over. A talk that holds nothing else asks for it when it is opened.
  @Test func aTalkWithoutAMessageBringsTheCardThatRanOut() async throws {
    let (demo, workspace) = try await open()
    await workspace.pauseSync()
    var samples = Samples()
    samples.thread = await demo.daemon.id("thr")
    let card = await demo.daemon.id("crd")
    await demo.daemon.add(
      thread: ThreadRecord(
        id: samples.thread, bot: "scout", space: "personal", title: "Permits", sessionNo: 1,
        labels: Labels(spaces: [], private: false, untrusted: false, privateSources: []),
        createdAt: Date().millis))
    await demo.daemon.add(
      card: samples.card(samples.approval(expiresIn: -29), id: card, state: .expired))
    await demo.daemon.turn { $0.oldest = $0.log.last!.seq + 1 }
    await workspace.resumeSync()
    let model = ThreadModel(samples.thread, workspace: workspace)
    let task = running(model)
    defer { task.cancel() }
    try await eventually("the screen asks for it") { model.lacksEarlier }
    #expect(model.content.cards.isEmpty)
    await model.bringEarlier()
    try await eventually("it came") { model.content.cards.map(\.id) == [card] }
    #expect(!model.lacksEarlier)
  }

  /// Under the lock the words belong to what is secret. Neither Return, nor a turn by voice, nor another thread takes them
  /// away from it.
  @Test func underTheLockTheWordsGoWithTheSecretAlone() async throws {
    let (demo, workspace) = try await open()
    let id = try #require(try await first("poppy", workspace))
    let model = ThreadModel(id, workspace: workspace)
    let task = running(model)
    defer { task.cancel() }
    try await eventually("loaded") { model.isLoaded && model.content.thread != nil }
    let (talks, before) = await (demo.daemon.threads.count, demo.daemon.messages.count)
    model.text = "The Wi-Fi is"
    model.composer.isLocked = true
    #expect(!model.canSend)
    #expect(await !model.sendMessage())
    #expect(await model.askInNewThread() == nil)
    #expect(model.text == "The Wi-Fi is" && model.problem == nil)
    #expect(await demo.daemon.messages.count == before)
    #expect(await demo.daemon.threads.count == talks)

    try await model.composer.say(secret: "Heron#Mast77 ")
    #expect(model.text.isEmpty)
    let sent = await demo.daemon.seen.last { $0.path == "/secrets/vault" }
    #expect(String(decoding: try #require(sent).body, as: UTF8.self).contains("Heron#Mast77 \""))
    model.composer.isLocked = false
    model.text = "Thanks"
    #expect(model.canSend)
  }

  @Test func aLongRunOffersAnotherThread() async throws {
    let (demo, workspace) = try await open()
    let id = try #require(try await first("post", workspace))
    let model = ThreadModel(id, workspace: workspace)
    let task = running(model)
    defer { task.cancel() }
    model.text = "wait"
    await model.send()
    try await eventually("the run goes on") { model.isRunning }
    let from = try #require(model.offersNewThreadFrom)
    #expect(from > Date(timeIntervalSinceNow: 50) && from < Date(timeIntervalSinceNow: 70))
    model.text = "something else"
    let other = try #require(await model.askInNewThread())
    #expect(other != id)
    #expect(model.text.isEmpty)
    try await eventually("the words go there") {
      await demo.daemon.messages.contains { $0.threadId == other && $0.role == .owner }
    }
  }

  @Test func aFileThatIsTooLargeUploadsNothing() async throws {
    let (demo, workspace) = try await open()
    let model = ThreadModel(
      try #require(try await first("poppy", workspace)), workspace: workspace)
    let before = await demo.daemon.uploads
    await model.take([
      PickedItem(
        PickedFile(data: Data(count: 51 * 1024 * 1024), name: "film.mov", type: .quickTimeMovie))
    ])
    #expect(model.attachments.isEmpty)
    #expect(model.problem?.contains("50 MB") == true)
    #expect(await demo.daemon.uploads == before)
  }

  /// The message waits for its files, and Send keeps its place beside Stop meanwhile.
  @Test func aFileOfAnotherAppIsReadBesideTheScreen() async throws {
    let (_, workspace) = try await open()
    let id = try #require(try await first("post", workspace))
    let model = ThreadModel(id, workspace: workspace)
    let follow = running(model)
    defer { follow.cancel() }
    let file = FileManager.default.temporaryDirectory.appending(path: "\(UUID()).txt")
    try Data("notes".utf8).write(to: file)
    defer { try? FileManager.default.removeItem(at: file) }
    model.text = "wait"
    await model.send()
    try await eventually("the run goes on") { model.canStop }
    model.text = "with it"
    let reading = Task { await model.take([PickedItem(url: file)]) }
    try await eventually("reads or has read") { !model.canSend || !model.attachments.isEmpty }
    #expect(model.canStop && model.offersSend)
    await reading.value
    #expect(model.canSend && model.attachments.map(\.name) == [file.lastPathComponent])
    await model.take([PickedItem(url: file.appending(path: "missing"))])
    #expect(model.problem == "This file cannot be read." && model.attachments.count == 1)
  }

  /// Two taps and a key in one go: each text is sent or kept once, and none takes the place of another.
  @Test func nothingIsLostBetweenTwoTaps() async throws {
    let (demo, workspace) = try await open()
    let id = try #require(try await first("poppy", workspace))
    let model = ThreadModel(id, workspace: workspace)
    let follow = running(model)
    defer { follow.cancel() }
    try await eventually("loaded") { model.isLoaded }
    await demo.daemon.turn { $0.holds = "/state/unsent" }
    model.text = "one"
    try await eventually("the first text is on its way") {
      await demo.daemon.seen.contains { $0.method == "PUT" && $0.path.hasPrefix("/state/unsent") }
    }
    async let one = model.send()
    await Task.yield()
    try await eventually("the field is empty") { model.text.isEmpty }
    model.text = "two"
    async let two = model.send()
    try await eventually("the field is empty again") { model.text.isEmpty }
    model.text = "three"
    // Neither tap waits for the draft that is still on its way.
    try await eventually("both are sent, in order") {
      await demo.daemon.messages.filter { $0.threadId == id && $0.role == .owner }.suffix(2)
        .flatMap(\.blocks)
        == ["one", "two"].map {
          .text(TextBlock(text: $0, inputKind: .typed))
        }
    }
    await demo.daemon.letGo()
    _ = await (one, two)
    #expect(model.text == "three" && model.problem == nil)
    try await eventually("kept") {
      try await workspace.store.composer(id).text.text == "three"
    }
    #expect(model.text == "three")
  }

  /// The outbox has no room. What was sent comes back before what was typed since.
  @Test func whatCannotBeSentComesBackBeforeTheNewText() async throws {
    let (demo, workspace) = try await open()
    let id = try #require(try await first("poppy", workspace))
    let model = ThreadModel(id, workspace: workspace)
    let follow = running(model)
    defer { follow.cancel() }
    try await eventually("loaded") { model.isLoaded }
    await demo.daemon.turn {
      $0.unreachable = .noInternet
      $0.cut()
    }
    try await eventually("the link is gone") { workspace.link == .noInternet }
    for _ in 0..<OutboxLimits.items {
      try await workspace.store.enqueue(
        Mutation(kind: .other, route: "POST /x"), id: UUID(), at: Date().millis)
    }
    model.text = "first"
    let sent = Task { await model.send() }
    // The next key comes before the answer of the store.
    for _ in 0..<1000 where !model.text.isEmpty { await Task.yield() }
    try #require(model.text.isEmpty && model.problem == nil)
    model.text = "second"
    await sent.value
    #expect(model.text == "first\nsecond")
    #expect(model.problem != nil)
  }

  /// The store is asked what it holds, and before its answer is there the next key comes and is saved.
  @Test func aLateAnswerOfTheStoreTakesNoKeyAway() async throws {
    let (_, workspace) = try await open()
    let id = try #require(try await first("poppy", workspace))
    let model = ThreadModel(id, workspace: workspace)
    let store = workspace.store
    let (answers, answer) = AsyncStream<Void>.makeStream()
    var (isHeld, held) = (false, 0)
    model.readComposer = {
      let composer = try await store.composer(id)
      guard isHeld, !composer.dirty, composer.text.text == "message" else { return composer }
      (isHeld, held) = (false, held + 1)
      for await _ in answers { break }
      return composer
    }
    let follow = running(model)
    defer { follow.cancel() }
    try await eventually("loaded") { model.isLoaded }
    isHeld = true
    model.text = "message"
    try await eventually("the store answers what was typed until now") { held == 1 }
    model.text = "message "
    try await eventually("the key is saved") {
      try await store.composer(id).text.text == "message "
    }
    answer.yield()
    for _ in 0..<200 {
      await Task.yield()
      try #require(model.text == "message ")
    }
  }

  // MARK: What was typed before

  private func typed(_ text: String) -> UnsentText {
    UnsentText(text: text, ranges: [], attachments: [])
  }

  /// Typed without a connection, and the app was started again.
  @Test func whatWasTypedOfflineComesBack() async throws {
    let (_, workspace) = try await open()
    let id = try #require(try await first("poppy", workspace))
    try await workspace.store.type(typed("not sent yet"), in: id)
    #expect(try await workspace.store.composer(id).dirty)
    let model = ThreadModel(id, workspace: workspace)
    let follow = running(model)
    defer { follow.cancel() }
    try await eventually("it is there") { model.text == "not sent yet" }
  }

  /// The field is empty after Send, so what was written on the other device comes into it. Nothing is asked. The same
  /// when it is emptied by hand.
  @Test(arguments: [true, false])
  func theOtherTextComesIntoTheEmptyField(isSent: Bool) async throws {
    let (demo, workspace) = try await open()
    let id = try #require(try await first("poppy", workspace))
    let model = ThreadModel(id, workspace: workspace)
    let follow = running(model)
    defer { follow.cancel() }
    try await eventually("loaded") { model.isLoaded }
    await demo.daemon.turn { $0.holds = "/state/unsent" }
    model.text = "mine"
    try await eventually("mine is kept") {
      try await workspace.store.composer(id).text.text == "mine"
    }
    let theirs = try JSONDecoder().decode(
      JSONValue.self, from: JSONEncoder().encode(typed("theirs")))
    await demo.daemon.store("unsent:\(id)", theirs, "dev_other")
    try await eventually("it is on offer") { model.other?.text == "theirs" }
    if isSent { await model.send() } else { model.text = "" }
    try await eventually("it is in the field") { model.text == "theirs" && model.other == nil }
    await demo.daemon.letGo()
    #expect(await demo.daemon.state["unsent:\(id)"]?.value == theirs)
  }

  @Test func aKeyBeforeTheStoredTextTakesNothingAway() async throws {
    let (_, workspace) = try await open()
    let id = try #require(try await first("poppy", workspace))
    try await workspace.store.type(typed("from before"), in: id)
    let model = ThreadModel(id, workspace: workspace)
    model.text = "new"
    model.edited(
      TextChange(range: NSRange(location: 0, length: 0), replacement: "new", isPasted: true))
    #expect(try await workspace.store.composer(id).text.text == "from before")
    await model.send()
    #expect(try await workspace.store.outbox().isEmpty, "the owner did not see both yet")
    #expect(model.text == "from before\nnew")
    #expect(model.ranges == [TextSpan(start: 12, end: 15, kind: .pasted)])
    try await eventually("both are stored") {
      try await workspace.store.composer(id).text.text == "from before\nnew"
    }
  }

  /// A file alone adds no words, so the words cannot tell that something came in (SS-23).
  @Test func aFileFromBeforeIsSeenBeforeItGoes() async throws {
    let (demo, workspace) = try await open()
    let id = try #require(try await first("poppy", workspace))
    let data = Data("from before".utf8)
    let file = try await workspace.attach(data, name: "lease.txt", mediaType: "text/plain")
    try await workspace.store.add(file, in: id)
    let model = ThreadModel(id, workspace: workspace)
    model.text = "new"
    await model.send()
    #expect(try await workspace.store.outbox().isEmpty, "the owner did not see the file yet")
    #expect(model.text == "new" && model.attachments == [file])
    await model.send()
    try await eventually("both go with the next tap") {
      await demo.daemon.messages.contains { $0.role == .owner && $0.blocks.count == 2 }
    }
  }

  // MARK: History

  /// Nothing else happens in the thread, so only the pull itself can bring the older page.
  @Test func olderMessagesComeInAQuietThread() async throws {
    let (demo, workspace) = try await open()
    let id = try #require(try await first("poppy", workspace))
    let old = Date().millis
    await demo.daemon.turn { daemon in
      for n in 0..<150 {
        daemon.add(
          message: MessageRecord(
            id: daemon.id("msg"), threadId: id, role: .bot, source: .bot,
            blocks: [.text(TextBlock(text: "old \(n)"))], origin: .agent, createdAt: old))
      }
    }
    // Anything arriving after the first page opens extends that page by design.
    try await eventually("all 150 messages are on this device") {
      try await workspace.store.thread(id, limit: 1000).messages.contains {
        $0.blocks == [.text(TextBlock(text: "old 149"))]
      }
    }
    let model = ThreadModel(id, workspace: workspace)
    let follow = running(model)
    defer { follow.cancel() }
    try await eventually("the last page") {
      model.content.messages.count == 60
        && model.content.messages.last?.blocks == [.text(TextBlock(text: "old 149"))]
    }
    await model.loadOlder()
    try await eventually("one more") { model.content.messages.count == 120 }
    await model.loadOlder()
    try await eventually("all") { model.content.messages.count > 150 && !model.content.more }
  }

  /// The daemon says that there is more and sends nothing. It is asked once and not for ever.
  @Test func anEmptyPageEndsTheHistory() async throws {
    let demo = try await Demo(.scene("one"), pace: .milliseconds(1))
    let talk = try #require(await demo.daemon.threads.first)
    let id = talk.id
    // The page read at connection must leave something for the pull.
    await demo.daemon.turn {
      for _ in 0..<100 {
        $0.append(.threadUpdated(ThreadChanged(thread: talk)), in: id)
      }
    }
    await demo.client.start()
    guard case .open(let workspace) = demo.client.phase else { throw CancellationError() }
    try await eventually("the link is live") { workspace.link.isLive }
    let model = ThreadModel(id, workspace: workspace)
    let follow = running(model)
    defer { follow.cancel() }
    try await eventually("loaded") { model.isLoaded }
    try #require(model.content.older == id)
    await demo.daemon.turn { $0.broken = .emptyHistory }
    let before = await demo.daemon.seen.count { $0.path.contains("/events") }
    let pull = Task { await model.loadOlder() }
    try await eventually("it asks") {
      await demo.daemon.seen.count { $0.path.contains("/events") } > before
    }
    try await eventually("the pull ends") { !model.isLoadingOlder }
    await demo.daemon.turn { $0.broken = nil }
    await pull.value
    try await eventually("the beginning is known") { model.content.older == nil }
    await model.loadOlder()
    #expect(await demo.daemon.seen.count { $0.path.contains("/events") } == before + 1)
  }

  // MARK: What an event says about a message

  private struct KeptLine: MessageLineKind {
    static let event = "sample.kept"
    static func line(_ payload: JSONObject) -> MessageLine? { MessageLine("Noted") }
  }

  @Test func theLineOfAnEventStandsBelowItsMessage() async throws {
    let (demo, workspace) = try await open()
    let id = try #require(try await first("poppy", workspace))
    let model = ThreadModel(id, workspace: workspace, catalog: Catalog([.line(KeptLine.self)]))
    let follow = running(model)
    defer { follow.cancel() }
    try await eventually("loaded") { model.isLoaded }
    let message = try #require(model.content.messages.first { $0.role == .owner }).id
    await demo.daemon.append(
      .unknown("sample.kept", .object(["messageId": .string(message)])), in: id)
    try await eventually("it is there") {
      model.items.map(\.row).contains(.line(message, 0, MessageLine("Noted")))
    }
    let place = try #require(
      model.items.map(\.row).firstIndex(of: .line(message, 0, MessageLine("Noted"))))
    guard case .message(let above) = model.items[place - 1].row else {
      Issue.record("it stands somewhere else")
      return
    }
    #expect(above.id == message)
  }

  // MARK: Stop

  /// Words in the field do not take Stop away.
  @Test func stopStandsBesideSend() async throws {
    let (_, workspace) = try await open()
    let id = try #require(try await first("post", workspace))
    let model = ThreadModel(id, workspace: workspace)
    let follow = running(model)
    defer { follow.cancel() }
    #expect(!model.canStop && model.offersSend)
    model.text = "wait"
    await model.send()
    try await eventually("the run goes on") { model.isRunning }
    #expect(model.canStop && !model.offersSend)
    model.text = "and this"
    #expect(model.canStop && model.offersSend && model.canSend)
    await model.stop()
    try await eventually("stopped") { !model.canStop }
    #expect(model.offersSend && model.text == "and this")
  }

  /// Without a connection the tap is kept and says so, and it goes first when the line is back.
  @Test func stopIsTakenWithoutAConnection() async throws {
    let (demo, workspace) = try await open()
    let id = try #require(try await first("post", workspace))
    let model = ThreadModel(id, workspace: workspace)
    let follow = running(model)
    defer { follow.cancel() }
    model.text = "wait"
    await model.send()
    try await eventually("the run goes on") { model.isRunning }
    await demo.daemon.turn {
      $0.unreachable = .noInternet
      $0.cut()
    }
    try await eventually("the link is gone") { workspace.link == .noInternet }
    #expect(model.canStop && !model.isRunning && !model.stopWaits)
    await model.stop()
    try await eventually("it says so") { model.stopWaits && model.isStopping }
    let before = await demo.daemon.seen.count
    await demo.daemon.turn { $0.unreachable = nil }
    try await eventually("stopped") { !model.canStop }
    #expect(!model.stopWaits)
    #expect(await demo.daemon.seen[before].path.hasSuffix("/cancel"))
  }

  /// The host said that the app is too old and signed nothing, so Stop does not go to it. The thread says that it waits.
  @Test func stopWaitsForAProof() async throws {
    let (demo, workspace) = try await open()
    let id = try #require(try await first("post", workspace))
    let model = ThreadModel(id, workspace: workspace)
    let follow = running(model)
    defer { follow.cancel() }
    model.text = "wait"
    await model.send()
    try await eventually("the run goes on") { model.isRunning }
    await demo.daemon.turn {
      $0.refusalsAreSigned = false
      $0.refusals["/sync"] = ErrorBody(code: .clientTooOld, message: "", retryable: false)
      $0.refusals["/runs"] = $0.refusals["/sync"]
      $0.cut()
    }
    try await eventually("it says so") {
      if case .tooOld = workspace.link { true } else { false }
    }
    await model.stop()
    try await eventually("it waits") { model.isStopping }
    #expect(model.stopWaits)
  }

  // MARK: What got nowhere

  @Test func aStopThatFailedCanBeTappedAgain() async throws {
    let (demo, workspace) = try await open()
    let id = try #require(try await first("post", workspace))
    let model = ThreadModel(id, workspace: workspace)
    let follow = running(model)
    defer { follow.cancel() }
    model.text = "wait"
    await model.send()
    try await eventually("the run goes on") { model.isRunning }
    await demo.daemon.turn {
      $0.refusals["/runs"] = ErrorBody(code: .conflict, message: "", retryable: false)
    }
    await model.stop()
    try await eventually("refused") { model.content.outbox.contains { $0.state == .refused } }
    #expect(!model.isStopping && model.canStop)
    await demo.daemon.turn { $0.refusals = [:] }
    await model.stop()
    try await eventually("stopped") { !model.canStop }
  }

  /// The item can still be discarded when its answer is missing or only part of it is readable.
  @Test(
    arguments: [
      [:],
      ["answer": .object(["option": .string("First"), "text": .string("Second")])],
      ["answer": .object(["text": .string("Private"), "action": .string("edit")])],
    ] as [JSONObject])
  func aHeldAnswerThatCannotBeReviewedCanOnlyBeDiscarded(_ body: JSONObject) async throws {
    let (_, workspace) = try await open()
    let id = try #require(try await first("poppy", workspace))
    let content = try await workspace.store.thread(id)
    let card = try #require(content.cards.first { $0.kind == "question" })
    try await workspace.store.enqueue(
      Mutation(
        kind: .answer, route: "POST /cards/\(card.id)/answer", body: body, threadId: id,
        cardId: card.id),
      id: UUID(), at: Date().millis)
    let item = try #require(try await workspace.store.outbox().last).id
    try await workspace.store.settle(item, .held)
    let status = Timeline.status(
      of: card, try await workspace.store.thread(id), link: .live, canApprove: true, now: Date())
    #expect(status.held == item)
    #expect(status.heldWords == nil)
    let actions = Catalog(registrations).actions(card, status)
    #expect(actions.map(\.id) == ["discard"])
    guard case .discard(let discarded)? = actions.first?.effect else {
      Issue.record("The held answer must still be removable")
      return
    }
    #expect(discarded == item)
  }

  @Test func aMessageThatIsTooLongStaysInTheField() async throws {
    let (_, workspace) = try await open()
    let id = try #require(try await first("poppy", workspace))
    let model = ThreadModel(id, workspace: workspace)
    let long = String(repeating: "a", count: Workspace.largestMessage)
    model.text = long
    await model.send()
    #expect(model.text == long)
    #expect(model.problem == Words.tooLong(Workspace.largestMessage))
    #expect(model.problem?.contains("1 MB") == true)
    #expect(try await workspace.store.outbox().isEmpty)
  }

  @Test func theRosterFollowsPinAndHide() async throws {
    let (demo, workspace) = try await open()
    let roster = RosterModel(workspace: workspace)
    let follow = Task { await roster.follow() }
    defer { follow.cancel() }
    try await eventually("five bots") { roster.faces.count == 5 }
    try await eventually("pinned") { roster.pinned.map(\.id) == ["poppy"] }
    let post = try #require(roster.others.first { $0.id == "post" })
    #expect(post.needs.count == 1)
    await roster.hide("scout", true)
    #expect(roster.hidden.map(\.id) == ["scout"])
    try await eventually("the daemon has it") {
      guard case .object(let value)? = await demo.daemon.state["roster"]?.value else {
        return false
      }
      return value["hidden"] == .array([.string("scout")])
    }
  }

  private func first(_ bot: Slug, _ workspace: Workspace) async throws -> ThreadId? {
    for await content in workspace.store.observeRoster() {
      if let thread = content.threads.first(where: { $0.thread.bot == bot }) { return thread.id }
    }
    return nil
  }
}

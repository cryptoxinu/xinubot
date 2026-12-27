import CryptoKit
import Foundation
import Testing
import XinuPlatform
import XinuProtocol
import XinuSigning

@testable import XinuStore

/// The store of a Mac: every word and every file of it is sealed, and it does all that an open one does.
@Suite(.timeLimit(.minutes(2))) struct SealTests {
  private let folder = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString)
  private let key = Data((0..<32).map { UInt8($0) })
  private let canary = "canary-7431"

  private func clean() { try? FileManager.default.removeItem(at: folder) }

  private func store(_ key: Data?) throws -> Store {
    try Store(StoreLocation(folder: folder, key: key), of: "one")
  }

  /// The canary in every place where a word of the owner, of a bot or of a home can stand.
  private func fill(_ store: Store) async throws {
    let question = CardRecord.Body.question(
      QuestionCard(prompt: canary, options: [canary], allowFreeText: true))
    let cards = [
      CardRecord(
        id: ulid("crd", 1), threadId: thread, state: .open, createdBy: .bot, body: question),
      CardRecord(
        id: ulid("crd", 2), threadId: thread, state: .open, createdBy: .bot,
        body: .notice(NoticeCard(code: "budget", text: canary, actions: [.ack]))),
    ]
    try await store.replace(
      with: snapshot(threads: [threadRecord(title: canary)], cards: cards))
    try await store.setBots([
      BotRecord(slug: canary, name: canary, state: .active, primary: true, spaces: [])
    ])
    try await store.apply([
      said(1, canary),
      event(2, .runState(RunStateChanged(runId: "run_1", state: .failed, reason: canary))),
      event(3, .runState(RunStateChanged(runId: "run_2", state: .running))),
      event(4, .stepProgress(StepProgress(runId: "run_2", tool: "mail", summary: canary))),
    ])
    try await store.applyState([unsentEntry(canary, rev: 1)])
    try await store.type(unsent(canary + " mine"), in: thread)
    try await store.applyState([unsentEntry(canary + " theirs", rev: 2)])
    try await store.enqueue(
      Mutation(
        kind: .message, route: "POST /bots/\(canary)/threads", body: ["text": .string(canary)],
        threadId: thread), id: UUID(), at: 1)
    let view = KitView(
      id: ulid("vw", 1), rev: 1, title: canary,
      blocks: [.text(ProseBlock(id: "words", text: canary))])
    try await store.keepView(view, of: thread)
    try await store.keepState(["day": .string(canary)], of: view.id)
    try await store.keep(halfWritten: ["text": .string(canary)], on: ulid("crd", 1))
    try await store.keepHouse(
      HouseView(
        asOf: 1, place: .here, line: canary, rooms: [], parts: [], groups: [], links: [],
        candidates: [], names: [],
        counts: HouseCounts(on: 0, noAnswer: 0, candidates: 0, hubs: 0, speakers: 0)))
    try await store.keepPermissions(.array([.string(canary)]))
    try await store.setKeptViews([keptView(1, canary)], asked: store.link())
    try await store.keepList(
      ListCopy(json: Data("[\"\(canary)\"]".utf8), readAt: 1), as: "tasks/\(canary)",
      asked: store.link())
    let item = VaultItem(
      id: ulid("itm", 1), space: "personal", kind: .login, title: canary,
      hint: VaultHint(user: canary),
      fields: [VaultFieldShown(name: "user", secret: false, value: canary)], places: [],
      everyBot: true, bots: [], version: 2, choice: .ask, count: 0, isProvisional: false, uses: 0,
      createdAt: 1, updatedAt: 1)
    try await store.replaceVault(
      VaultItemsAnswer(items: [item], setUp: true, opens: true, paper: .waits, asks: [canary]))
    try await store.put(item)
    try await store.keepOffline(
      VaultEnvelopeAnswer(
        envelope: VaultEnvelope(
          installation: "one", item: item.id, version: 1, space: "personal", kind: .login,
          title: canary, fields: [], sealed: "made up"), ownerPub: "made up", ownerWrap: "made up"))
    let file = {
      AttachmentBlock(blob: $0, name: "\(canary).jpg", mediaType: "image/jpeg", size: 1)
    }
    let picked = PickedOriginal(
      original: file(String(repeating: "d", count: 64)),
      copy: file(String(repeating: "e", count: 64)), hasPlace: true)
    try await store.keepOriginal(picked)
  }

  /// Whether the word lies open in any file of the folder.
  private func liesOpen() throws -> Bool {
    let all = FileManager.default.enumerator(at: folder, includingPropertiesForKeys: nil)
    let files = (all?.allObjects as? [URL] ?? []).filter { !$0.hasDirectoryPath }
    #expect(!files.isEmpty)
    return try files.contains {
      try Data(contentsOf: $0).range(of: Data(canary.utf8)) != nil
    }
  }

  @Test(arguments: [true, false]) func noWordLiesOpenOnTheDisk(isSealed: Bool) async throws {
    defer { clean() }
    let store = try store(isSealed ? key : nil)
    try await fill(store)
    let bytes = Data((canary + " in a file").utf8)
    let (own, seen) = (String(repeating: "a", count: 64), String(repeating: "b", count: 64))
    try store.keepOwnFile(bytes, as: own)
    let coming = try store.newFile()
    try coming.write(bytes)
    try coming.finish()
    // The same search has to find the word where nothing is sealed, or it proves nothing.
    #expect(try liesOpen() == !isSealed)
    try store.keepSeenFile(movedFrom: coming.url, as: seen, since: store.purges)
    #expect(store.file(own) == bytes && store.file(seen) == bytes)
    try store.close()
    #expect(try liesOpen() == !isSealed)
  }

  private struct Said: Equatable {
    let roster: RosterContent
    let messages: [MessageRecord]
    let cards: [CardRecord]
    let run: RunStatus?
    let composer: ComposerText
    let view: ViewCopy?
    let kept: [KeptView]?
    let list: ListCopy?
    let vault: VaultContent
    let offline: VaultEnvelopeAnswer?
    let house: HouseView?
    let permissions: JSONValue?
    let picked: [Sha256: PickedOriginal]
    let routes: [String]
    let texts: [JSONValue?]
  }

  /// The two answer every question in the same words.
  @Test func aSealedStoreSaysWhatAnOpenOneSays() async throws {
    defer { clean() }
    let stores = [try store(key), try Store(.memory, of: "one")]
    for store in stores { try await fill(store) }
    var said: [Said] = []
    for store in stores {
      var rosters = store.observeRoster().makeAsyncIterator()
      let roster = try #require(await rosters.next())
      #expect(roster.waiting.count == 2 && roster.bots.map(\.name) == [canary])
      let content = try await store.thread(thread)
      #expect(content.run?.progress == canary && content.outbox.count == 1)
      let composer = try await store.composer(thread)
      #expect(composer.other == unsent(canary + " theirs"))
      let view = try await store.view(ulid("vw", 1))
      #expect(view?.state == ["day": .string(canary)])
      #expect(try await store.keptViews()?.map(\.name) == [canary])
      let begun = try await store.halfWritten(on: ulid("crd", 1))
      #expect(begun == ["text": .string(canary)])
      let talks = try await store.talks(of: ["run_1", ulid("msg", 1)])
      #expect(talks.found == [thread] && talks.isWhole)
      let vault = try await store.vault()
      #expect(vault.items.map(\.title) == [canary] && vault.asks == [canary])
      #expect(try await store.outdated() == [ulid("itm", 1)])
      let (house, permissions) = (try await store.house(), try await store.permissions())
      said.append(
        Said(
          roster: roster, messages: content.messages, cards: content.cards, run: content.run,
          composer: composer, view: view, kept: try await store.keptViews(),
          list: try await store.list("tasks/\(canary)"), vault: vault,
          offline: try await store.kept(ulid("itm", 1)), house: house, permissions: permissions,
          picked: try await store.originals(of: [String(repeating: "e", count: 64)]),
          routes: content.outbox.map(\.mutation.route),
          texts: content.outbox.map { $0.mutation.body["text"] }))
    }
    #expect(said[0] == said[1] && said[0].picked.count == 1)
    #expect(said[0].list != nil)
    #expect(said[0].offline?.envelope.title == canary)
    // A name that is asked for inside of a sealed text is found, and what was removed is gone.
    let purge = XinuProtocol.PurgeApplied(
      n: 1, tombstoneId: "tmb_1", refs: [thread], seqs: [1], proof: proof)
    for store in stores {
      try await store.apply([event(5, .purgeApplied(purge), in: nil)])
      #expect(try await store.outbox().isEmpty)
      #expect(try await store.thread(thread).messages.isEmpty)
      try store.close()
    }
  }

  /// It goes up opened, a part at a time, and lies on the disk only sealed.
  @Test func aLargeSealedFileGoesUpInParts() async throws {
    defer { clean() }
    let store = try store(key)
    let rest = Data(repeating: 2, count: 3 * piece + 5)
    let bytes = Data(repeating: 1, count: Store.partSize - 1) + rest
    let sha = sha256Hex(bytes)
    try store.keepOwnFile(bytes, as: sha)
    let parts = await store.parts(of: sha)
    #expect(parts.map(\.size) == [Store.partSize, rest.count - 1])
    var back = Data()
    for part in parts {
      guard case .sealed(let file, let range) = part.file else {
        Issue.record("it lies open")
        continue
      }
      let piece = try file.bytes(range)
      #expect(sha256Hex(piece) == part.sha)
      back.append(piece)
    }
    #expect(back == bytes)
    try store.close()
  }

  @Test func onlyItsOwnKeyOpensIt() async throws {
    defer { clean() }
    let first = try store(key)
    try await fill(first)
    try first.close()
    for other in [nil, Data(repeating: 9, count: 32), Data([1])] {
      #expect(throws: StoreError.anotherKey) { _ = try store(other) }
    }
    let again = try store(key)
    #expect(try await again.thread(thread).messages.count == 1)
    try again.close()
  }

  /// What was written in the open is not taken for a sealed store.
  @Test func anOpenStoreIsNotSealedLater() throws {
    defer { clean() }
    try store(nil).close()
    #expect(throws: StoreError.anotherKey) { _ = try store(key) }
  }

  @Test func withTheStoreGoesItsKey() throws {
    defer { clean() }
    let store = try store(key)
    let sha = String(repeating: "a", count: 64)
    try store.keepOwnFile(Data("x".utf8), as: sha)
    let late = try store.newFile()
    try late.write(Data("x".utf8))
    try store.close()
    #expect(store.file(sha) == nil)
    #expect(throws: StoreError.closed) { try late.finish() }
  }

  /// A Mac with an open disk keeps its store in memory. A file on its way lies on the disk all the same.
  @Test func aStoreInMemoryWritesNoWordToTheDisk() throws {
    let store = try Store(.memory, of: "one")
    let coming = try store.newFile()
    try coming.write(Data(canary.utf8))
    try coming.finish()
    #expect(try Data(contentsOf: coming.url).range(of: Data(canary.utf8)) == nil)
    #expect(try store.bytes(ofNew: coming.url) == Data(canary.utf8))
    try store.close()
    #expect(!FileManager.default.fileExists(atPath: coming.url.path))
  }

  /// Three weeks away change nothing here. After thirty days what the daemon has goes, and what the owner wrote stays.
  @Test func afterAMonthTheMirrorIsReadAnew() async throws {
    let store = try Store(.memory, of: "one")
    try await fill(store)
    try await store.noteContact(at: 1000)
    #expect(try await !store.dropOldMirror(at: 1000 + Store.offlineLimit))
    #expect(try await store.thread(thread).messages.count == 1)
    #expect(try await store.dropOldMirror(at: 1001 + Store.offlineLimit))
    let content = try await store.thread(thread)
    #expect(content.thread == nil && content.messages.isEmpty && content.cards.isEmpty)
    #expect(try await store.house() == nil)
    #expect(try await store.outbox().count == 1)
    #expect(try await store.composer(thread).text == unsent(canary + " mine"))
    let link = try await store.link()
    #expect(link.needsSnapshot && link.lastSeq == 0 && link.epoch == 1)
  }
}

private let piece = 64 * 1024

@Suite struct SealedFileTests {
  private let folder = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString)
  private let seal = Seal(SymmetricKey(size: .bits256))

  private func written(_ bytes: Data, inPiecesOf size: Int) throws -> URL {
    try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
    let writer = try FileWriter(folder.appending(path: UUID().uuidString), seal)
    for start in stride(from: 0, to: bytes.count, by: size) {
      try writer.write(bytes.dropFirst(start).prefix(size))
    }
    let end = try writer.finish()
    #expect(end.size == bytes.count)
    #expect(end.sha == SHA256.hash(data: bytes).map { String(format: "%02x", $0) }.joined())
    return writer.url
  }

  /// At the edge of a piece, one byte before and one behind it.
  @Test(arguments: [0, 1, piece - 1, piece, piece + 1, 3 * piece, 200_000])
  func everyByteComesBack(count: Int) async throws {
    defer { try? FileManager.default.removeItem(at: folder) }
    let bytes = Data((0..<count).map { UInt8(truncatingIfNeeded: $0 &* 31 &+ $0 >> 9) })
    for size in [1000, piece, 1_000_000] {
      let file = try #require(StoredFile(try written(bytes, inPiecesOf: size), seal))
      #expect(file.size == count)
      #expect(try file.bytes() == bytes)
      var all = Data()
      try await file.pieces(of: 10_000) {
        #expect($0.count <= 10_000)
        all.append($0)
      }
      #expect(all == bytes)
      for range in [0..<count, count / 3..<count / 2, count..<count, max(0, count - 1)..<count] {
        #expect(try file.bytes(range) == bytes[range], "\(range)")
      }
      #expect(throws: (any Error).self) { try file.bytes(0..<count + 1) }
    }
  }

  /// Whoever can write to the disk makes no other file of it.
  @Test func aFileThatWasChangedDoesNotOpen() throws {
    defer { try? FileManager.default.removeItem(at: folder) }
    let bytes = Data(repeating: 7, count: 3 * piece)
    let whole = try Data(contentsOf: written(bytes, inPiecesOf: 100_000))
    let other = try Data(contentsOf: written(bytes, inPiecesOf: 100_000))
    let (head, part) = (16, piece + 28)
    let parts = (0..<3).map { Data(whole[(head + $0 * part)..<(head + ($0 + 1) * part)]) }
    let name = Data(whole.prefix(head))
    func join(_ parts: Data...) -> Data { parts.reduce(Data(), +) }
    let changed: [String: Data] = [
      "cut off": join(name, parts[0], parts[1]),
      "swapped": join(name, parts[1], parts[0], parts[2]),
      "from another file": join(name, other[head..<(head + part)], parts[1], parts[2]),
      "under another name": join(other.prefix(head), parts[0], parts[1], parts[2]),
      "empty": Data(),
      "only a name": name,
    ]
    for (what, bytes) in changed {
      let url = folder.appending(path: UUID().uuidString)
      try bytes.write(to: url)
      #expect(throws: (any Error).self, "\(what)") {
        _ = try StoredFile(url, seal)?.bytes()
      }
    }
  }
}

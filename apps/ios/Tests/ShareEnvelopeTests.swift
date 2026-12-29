import Foundation
import Synchronization
import Testing
import XinuPlatform
import XinuProtocol
import XinuSecurity

@testable import XinuDemo
@testable import XinuPhone
@testable import XinuShared
@testable import XinuSync

private struct Ended: Error {}

/// What is shared from other apps, from the share sheet to the talk. The Mac here is the invented one of the demo.
@MainActor @Suite struct ShareEnvelopeTests {
  private let root = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString)
  private let secret = "The code for the door is 4711."
  private let start = Date(timeIntervalSince1970: 1_798_300_000)
  private var folder: SharedFolder { SharedFolder(root: root) }

  private func clean() { try? FileManager.default.removeItem(at: root) }

  private func key() -> any PushKey {
    SoftwareVault().makePushKey(KeyRef(for: "a pairing"))
  }

  /// Every byte that lies in the folder.
  private func bytes() throws -> [Data] {
    let all = FileManager.default.enumerator(at: root, includingPropertiesForKeys: nil)
    return try (all?.compactMap { $0 as? URL } ?? []).filter { !$0.hasDirectoryPath }
      .map { try Data(contentsOf: $0) }
  }

  private func fill(_ writer: ShareWriter, _ file: Data) throws {
    try writer.add(secret)
    writer.add(try #require(URL(string: "https://fares.example/trip")))
    let source = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString)
    try file.write(to: source)
    defer { try? FileManager.default.removeItem(at: source) }
    try writer.add(file: source, name: "door.txt", type: "text/plain")
  }

  // MARK: The box

  @Test func onlyTheAppOpensItAndNothingOfItIsPlainOnTheDisk() throws {
    defer { clean() }
    let (own, other) = (key(), key())
    // Two pieces and a bit, so that their order and their end count.
    let file = Data(repeating: 7, count: 2 * ShareBox.piece) + Data(secret.utf8)
    let writer = try folder.outbox.begin(to: own.publicKey, on: "dev_1")
    try fill(writer, file)
    try writer.finish(comment: "Keep this: \(secret)", at: start)

    let plain = Data(secret.utf8)
    let all = try bytes()
    #expect(all.count == 2)
    for one in all { #expect(one.range(of: plain) == nil) }
    let names = Data("door.txt".utf8)
    for one in all { #expect(one.range(of: names) == nil) }

    let id = try #require(folder.outbox.waiting.first)
    let opened = try folder.outbox.open(id, with: own, on: "dev_1")
    #expect(opened.id == writer.id)
    #expect(opened.comment == "Keep this: \(secret)")
    #expect(opened.items.count == 3)
    #expect(try folder.outbox.file("1", of: id, with: own, on: "dev_1") == file)
    #expect(throws: ShareError.unreadable) {
      try folder.outbox.open(id, with: other, on: "dev_1")
    }
    #expect(throws: ShareError.unreadable) {
      try folder.outbox.open(id, with: own, on: "dev_2")
    }
  }

  @Test func aFileThatWasCutOrChangedIsRefused() throws {
    defer { clean() }
    let own = key()
    let writer = try folder.outbox.begin(to: own.publicKey, on: "dev_1")
    try fill(writer, Data(repeating: 7, count: 2 * ShareBox.piece + 5))
    try writer.finish(comment: "", at: start)
    let part = folder.outbox.folder.appending(path: writer.id.uuidString).appending(path: "1")
    let whole = try Data(contentsOf: part)
    var flipped = whole
    flipped[whole.count / 2] ^= 1
    for broken in [whole.prefix(2 * (ShareBox.piece + 16)), flipped, Data()] {
      try Data(broken).write(to: part)
      #expect(throws: ShareError.unreadable) {
        try folder.outbox.file("1", of: writer.id, with: own, on: "dev_1")
      }
    }
  }

  /// The system ends an extension whenever it likes. It is ended here before each of its steps on the disk.
  @Test func endedAtAnyStepThereIsAWholeEnvelopeOrNone() throws {
    defer { clean() }
    let own = key()
    var steps = 0
    for last in 0..<100 {
      let count = Counter()
      let outbox = ShareOutbox(folder: folder.outbox.folder) {
        if count.next() == last { throw Ended() }
      }
      do {
        let writer = try outbox.begin(to: own.publicKey, on: "dev_1")
        try fill(writer, Data("short".utf8))
        try writer.finish(comment: "", at: start)
        steps = last
        break
      } catch is Ended {
        #expect(folder.outbox.waiting.isEmpty, "a half one is shown after step \(last)")
      }
    }
    #expect(steps == 4, "begin, the file, the letter and the name")
    let id = try #require(folder.outbox.waiting.first)
    #expect(folder.outbox.waiting.count == 1)
    #expect(try folder.outbox.open(id, with: own, on: "dev_1").items.count == 3)
    folder.outbox.dropUnfinished(before: .distantFuture)
    let left = try FileManager.default.contentsOfDirectory(
      atPath: folder.outbox.folder.path(percentEncoded: false))
    #expect(left == [id.uuidString])
  }

  @Test func theTwentyFirstAndTheLargeFileAreRefused() throws {
    defer { clean() }
    let own = key()
    for _ in 0..<ShareOutbox.most {
      let writer = try folder.outbox.begin(to: own.publicKey, on: "dev_1")
      try writer.finish(comment: "one", at: start)
    }
    #expect(throws: ShareError.full) {
      try folder.outbox.begin(to: own.publicKey, on: "dev_1")
    }
    try folder.outbox.clear()
    // The file has a size and no content, so nothing of it is written here.
    let large = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString)
    let path = large.path(percentEncoded: false)
    #expect(FileManager.default.createFile(atPath: path, contents: nil))
    defer { try? FileManager.default.removeItem(at: large) }
    let handle = try FileHandle(forWritingTo: large)
    try handle.truncate(atOffset: UInt64(ShareOutbox.largestFile + 1))
    try handle.close()
    let writer = try folder.outbox.begin(to: own.publicKey, on: "dev_1")
    #expect(throws: ShareError.tooLarge) {
      try writer.add(file: large, name: "film.mov", type: "video/quicktime")
    }
    #expect(throws: ShareError.nothing) { try writer.finish(comment: "", at: start) }
  }

  // MARK: The app

  private struct Phone {
    let demo: Demo
    let desk: ShareDesk
    let clock: Hands
    @MainActor var workspace: Workspace? {
      if case .open(let workspace) = demo.client.phase { workspace } else { nil }
    }
  }

  private func opened() async throws -> Phone {
    let demo = try await Demo(pace: .milliseconds(1))
    let clock = Hands(start)
    let desk = ShareDesk(
      client: demo.client, folder: folder, identities: demo.identities, keys: demo.vault,
      now: { clock.now })
    await demo.client.start()
    await demo.client.unlock()
    let phone = Phone(demo: demo, desk: desk, clock: clock)
    let workspace = try #require(phone.workspace)
    try await eventually("it is live and knows its bots") {
      guard workspace.link.isLive else { return false }
      return await !demo.client.bots().isEmpty
    }
    return phone
  }

  private func eventually(_ what: Comment, _ holds: () async throws -> Bool) async throws {
    for _ in 0..<1500 {
      if try await holds() { return }
      try await Task.sleep(for: .milliseconds(5))
    }
    Issue.record(what)
  }

  /// What the daemon has of the owner that names this text.
  private func arrived(_ text: String, _ demo: Demo) async -> [MessageRecord] {
    await demo.daemon.messages.filter { message in
      message.role == .owner
        && message.blocks.contains {
          if case .text(let block) = $0 { block.text == text } else { false }
        }
    }
  }

  @Test func nothingIsSentBeforeTheTapAndOneMessageAfterIt() async throws {
    defer { clean() }
    let phone = try await opened()
    #expect(phone.desk.keep("What is this?", quoted: secret, for: nil))
    await phone.desk.look()
    let shown = try #require(phone.desk.shown)
    #expect(shown.comment == "What is this?")
    #expect(await arrived("What is this?", phone.demo).isEmpty)
    #expect(try await phone.workspace?.store.outbox().isEmpty == true)

    let bot = try #require(phone.desk.bots.first)
    await phone.desk.send(to: bot.slug, in: try #require(bot.usualSpace))
    try await eventually("it arrives") { await arrived("What is this?", phone.demo).count == 1 }
    let message = try #require(await arrived("What is this?", phone.demo).first)
    #expect(message.clientOpId == shown.id.uuidString.lowercased())
    #expect(
      message.blocks == [
        .text(TextBlock(text: "What is this?", inputKind: .typed)),
        .text(TextBlock(text: secret, inputKind: .quoted)),
      ])
    #expect(folder.outbox.waiting.isEmpty)
    #expect(phone.desk.shown == nil)
  }

  /// The app ended after the talk had the message and before the envelope was gone.
  @Test func afterACrashItIsStillOneMessage() async throws {
    defer { clean() }
    let phone = try await opened()
    #expect(phone.desk.keep("Only once", quoted: nil, for: nil))
    let id = try #require(folder.outbox.waiting.first)
    let bot = try #require(await phone.demo.client.bots().first)
    let workspace = try #require(phone.workspace)
    let sent = try await workspace.share(
      [.text(TextBlock(text: "Only once", inputKind: .typed))], with: bot.slug,
      in: try #require(bot.usualSpace), id: id)
    #expect(sent != nil)
    await phone.desk.look()
    #expect(phone.desk.shown == nil)
    #expect(folder.outbox.waiting.isEmpty)
    try await eventually("it arrives") { await arrived("Only once", phone.demo).count == 1 }
    // The same after the outbox has let go of it.
    try await eventually("nothing waits") { try await workspace.store.outbox().isEmpty }
    #expect(try await workspace.knows(message: id))
    #expect(try await !workspace.knows(message: UUID()))
  }

  @Test func afterTwoDaysItIsDeletedWithAWordAndNeverSent() async throws {
    defer { clean() }
    let phone = try await opened()
    #expect(phone.desk.keep("Old news", quoted: nil, for: nil))
    await phone.desk.look()
    let bot = try #require(phone.desk.bots.first)
    // It gets too old while the owner looks at it.
    phone.clock.now = start.addingTimeInterval(49 * 60 * 60)
    await phone.desk.send(to: bot.slug, in: try #require(bot.usualSpace))
    #expect(phone.desk.note?.contains("two days") == true)
    #expect(folder.outbox.waiting.isEmpty)

    phone.clock.now = start
    #expect(phone.desk.keep("Old news", quoted: nil, for: nil))
    phone.clock.now = start.addingTimeInterval(49 * 60 * 60)
    phone.desk.note = nil
    await phone.desk.look()
    #expect(phone.desk.shown == nil)
    #expect(phone.desk.note?.contains("two days") == true)
    #expect(folder.outbox.waiting.isEmpty)
    #expect(await arrived("Old news", phone.demo).isEmpty)
  }

  // MARK: For the vault

  /// L84a, rule 7: what was shared for the vault lies sealed until the unlock. Then it goes there, no bot is asked for, and
  /// nothing of it is left.
  @Test func whatIsForTheVaultGoesThereAndToNobodyElse() async throws {
    defer { clean() }
    #expect(!SharesToVault.isOn)
    let phone = try await opened()
    let own = try #require(try phone.demo.identities.identity())
    let push = try phone.demo.vault.pushKey(own.keys) ?? phone.demo.vault.makePushKey(own.keys)
    let writer = try folder.outbox.begin(to: push.publicKey, on: own.deviceId)
    try fill(writer, Data(secret.utf8))
    try writer.finish(comment: "", vault: "personal", at: start)
    for one in try bytes() { #expect(one.range(of: Data(secret.utf8)) == nil) }

    await phone.desk.look()
    #expect(phone.desk.shown == nil, "no bot is asked for")
    #expect(phone.desk.kept.count == 2, "the words, and the file")
    #expect(try bytes().isEmpty)
    #expect(await arrived(secret, phone.demo).isEmpty)
    #expect(try await phone.workspace?.store.outbox().isEmpty == true)
    phone.desk.keptIsRead()
    await phone.desk.look()
    #expect(phone.desk.kept.isEmpty, "it goes once")
  }

  @Test func withoutTheMacItWaitsSealed() async throws {
    defer { clean() }
    let phone = try await opened()
    let own = try #require(try phone.demo.identities.identity())
    let push = try phone.demo.vault.pushKey(own.keys) ?? phone.demo.vault.makePushKey(own.keys)
    let writer = try folder.outbox.begin(to: push.publicKey, on: own.deviceId)
    try writer.add(secret)
    try writer.finish(comment: "", vault: "work", at: start)
    await phone.demo.daemon.turn {
      $0.refusals["/secrets/vault"] = ErrorBody(
        code: .vaultUnavailable, message: "Xinu Host is away", retryable: true)
    }
    await phone.desk.look()
    #expect(phone.desk.kept.isEmpty && phone.desk.note?.contains("waits here, locked") == true)
    #expect(folder.outbox.waiting == [writer.id])
    for one in try bytes() { #expect(one.range(of: Data(secret.utf8)) == nil) }
    await phone.demo.daemon.turn { $0.refusals["/secrets/vault"] = nil }
    await phone.desk.look()
    #expect(phone.desk.kept.count == 1 && folder.outbox.waiting.isEmpty)
  }

  @Test func behindTheLockNothingOfItIsShown() async throws {
    defer { clean() }
    let phone = try await opened()
    #expect(phone.desk.keep(secret, quoted: nil, for: nil))
    phone.desk.close()
    let locked = try await Demo(pace: .milliseconds(1))
    let desk = ShareDesk(
      client: locked.client, folder: folder, identities: locked.identities, keys: locked.vault,
      now: { start })
    await desk.look()
    #expect(desk.shown == nil)
    #expect(desk.note == nil)
    #expect(folder.outbox.waiting.count == 1)
  }

  /// Rule 53: what the extensions hold goes in the same step as the store.
  @Test func theEndOfAPairingTakesItAway() throws {
    defer { clean() }
    let writer = try folder.outbox.begin(to: key().publicKey, on: "dev_1")
    try writer.finish(comment: secret, at: start)
    let store = root.appending(path: "Store")
    try PhoneVault(folder: store, shared: folder).destroy()
    #expect(try bytes().isEmpty)
    #expect(folder.outbox.waiting.isEmpty)
  }

  @Test func onlyTheCommentIsAnOrderOfTheOwner() throws {
    let link = try #require(URL(string: "https://fares.example/trip?pay=now"))
    let envelope = ShareEnvelope(
      id: UUID(), comment: "Is this good?",
      items: [
        .link(link), .text("Buy it now."), .file(name: "a.txt", type: "text/plain", path: "1"),
      ],
      createdAt: start)
    #expect(
      envelope.words == [
        .text(TextBlock(text: "Is this good?", inputKind: .typed)),
        .text(TextBlock(text: link.absoluteString, inputKind: .pasted)),
        .text(TextBlock(text: "Buy it now.", inputKind: .quoted)),
      ])
  }
}

private final class Counter: Sendable {
  private let count = Mutex(0)
  func next() -> Int {
    count.withLock {
      defer { $0 += 1 }
      return $0
    }
  }
}

/// The hands of a clock that a test moves.
@MainActor private final class Hands {
  var now: Date
  init(_ now: Date) { self.now = now }
}

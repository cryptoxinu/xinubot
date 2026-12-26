import Foundation
import Testing
import XinuPlatform
import XinuProtocol

@testable import XinuStore

/// A Mac's store is sealed, and an iPhone's lies as it is.
private let keys = [nil, Data(repeating: 3, count: 32)]

/// The bytes beside the database: they go when what named them goes, and never take more room than they may.
@Suite struct FilesTests {
  let folder = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString)

  private func clean() { try? FileManager.default.removeItem(at: folder) }

  private func sha(_ letter: Character) -> String { String(repeating: letter, count: 64) }

  private func block(_ sha: String) -> AttachmentBlock {
    AttachmentBlock(blob: sha, name: "a.jpg", mediaType: "image/jpeg", size: 1)
  }

  private func names() -> Set<String> {
    let all = FileManager.default.enumerator(at: folder, includingPropertiesForKeys: nil)
    return Set((all?.allObjects as? [URL] ?? []).map(\.lastPathComponent))
  }

  private func said(_ seq: Int, _ sha: String, in id: ThreadId = thread) -> EventFrame {
    var message = message(seq, "", in: id)
    message.blocks = [.attachment(block(sha))]
    return event(seq, .messageCreated(MessageCreated(message: message)), in: id)
  }

  /// A file that was fetched, whose bytes are its name.
  private func seen(_ sha: String, in store: Store, since purges: Int) throws {
    let file = try store.newFile()
    try file.write(Data(sha.utf8))
    try file.finish()
    try store.keepSeenFile(movedFrom: file.url, as: sha, since: purges)
  }

  /// The daemon names a file in a word of its own, which says nothing to this device. The message says it.
  @Test(arguments: keys) func aPurgeTakesThePicturesOfWhatItTakes(
    key: Data?
  ) async throws {
    defer { clean() }
    let store = try Store(StoreLocation(folder: folder, key: key), of: "one")
    try await store.replace(with: snapshot(threads: [threadRecord(), threadRecord(otherThread)]))
    let (gone, shared, left) = (sha("a"), sha("b"), sha("c"))
    var both = message(1, "")
    both.blocks = [.attachment(block(gone)), .attachment(block(shared))]
    try await store.apply([
      event(1, .messageCreated(MessageCreated(message: both))),
      said(2, shared, in: otherThread),
    ])
    for name in [gone, shared, left] {
      try seen(name, in: store, since: store.purges)
    }
    let open = try store.viewerCopy(Data("x".utf8), named: "gone.jpg")
    let before = store.purges
    let refs = [both.id, "blob:9d1f0c", "evt:1"]
    try await store.apply([
      event(
        3,
        .purgeApplied(
          XinuProtocol.PurgeApplied(
            n: 4, tombstoneId: "tmb_1", refs: refs, seqs: [1], proof: proof)), in: nil)
    ])
    #expect(store.file(gone) == nil && !names().contains(gone))
    #expect(store.file(shared) != nil)
    // What no row names was fetched for a page or left by an older app. It can be fetched again.
    #expect(store.file(left) == nil)
    #expect(!FileManager.default.fileExists(atPath: open.path))
    // A fetch that began before the purge brings nothing back.
    try seen(gone, in: store, since: before)
    #expect(!names().contains(gone))
    try store.close()
  }

  /// The whole talk goes: what waits, what is unsent, and the original beside its copy.
  @Test(arguments: keys) func aPurgeOfATalkTakesWhatWasNeverSent(
    key: Data?
  ) async throws {
    defer { clean() }
    let store = try Store(StoreLocation(folder: folder, key: key), of: "one")
    try await store.replace(with: snapshot())
    let (copy, original, waits) = (sha("a"), sha("b"), sha("c"))
    for name in [copy, original, waits] { try store.keepOwnFile(Data(name.utf8), as: name) }
    try await store.keepOriginal(
      PickedOriginal(original: block(original), copy: block(copy), hasPlace: true))
    try await store.add(block(copy), in: thread)
    let body = try JSONDecoder().decode(
      JSONValue.self, from: JSONEncoder().encode([MessageBlock.attachment(block(waits))]))
    try await store.enqueue(
      Mutation(
        kind: .message, route: "POST /threads/\(thread)/messages", body: ["blocks": body],
        threadId: thread), id: UUID(), at: 1)
    try await store.apply([
      event(
        1,
        .purgeApplied(
          XinuProtocol.PurgeApplied(
            n: 4, tombstoneId: "tmb_1", refs: [thread, "blob:9d1f0c"], seqs: [], proof: proof)),
        in: nil)
    ])
    #expect(names().isDisjoint(with: [copy, original, waits]))
    #expect(try await store.originals(of: [copy]).isEmpty)
    try store.close()
  }

  /// The mark of an original and the way back to its copy outlive the app, and go with the picture.
  @Test(arguments: keys) func whatWasPickedIsKnownAfterARestart(
    key: Data?
  ) async throws {
    defer { clean() }
    var store = try Store(StoreLocation(folder: folder, key: key), of: "one")
    try await store.replace(with: snapshot())
    let picked = PickedOriginal(original: block(sha("b")), copy: block(sha("a")), hasPlace: true)
    for name in [sha("a"), sha("b")] { try store.keepOwnFile(Data(name.utf8), as: name) }
    try await store.keepOriginal(picked)
    try await store.add(picked.original, in: thread)
    try store.close()
    store = try Store(StoreLocation(folder: folder, key: key), of: "one")
    #expect(try await store.originals(of: [sha("b")])[sha("b")] == picked)
    #expect(try await store.originals(of: [sha("a")])[sha("a")] == picked)
    // Only the original is named, and the other one is still there to be chosen.
    #expect(store.file(sha("a")) != nil)
    try await store.type(UnsentText(text: "", ranges: [], attachments: []), in: thread)
    try await store.dropUnnamed([sha("a"), sha("b")])
    #expect(try await store.originals(of: [sha("a"), sha("b")]).isEmpty)
    #expect(names().isDisjoint(with: [sha("a"), sha("b")]))
    try store.close()
  }

  /// The app can end while files are read, so the store knows how many are missing (FP-15).
  @Test func whatIsAwaitedIsKnownAfterARestart() async throws {
    defer { clean() }
    var store = try Store(StoreLocation(folder: folder), of: "one")
    try await store.replace(with: snapshot())
    try await store.expect(3, in: thread)
    try await store.add(block(sha("a")), in: thread)
    try await store.type(UnsentText(text: "words", ranges: [], attachments: []), in: thread)
    try store.close()
    store = try Store(StoreLocation(folder: folder), of: "one")
    #expect(try await store.composer(thread).awaited == 2)
    try await store.expect(0, in: thread)
    // One that nobody awaited is still added.
    try await store.add(block(sha("b")), in: thread)
    #expect(try await store.composer(thread).awaited == 0)
    try store.close()
  }

  @Test func theOldestPicturesGoWhenTheyTakeTooMuch() throws {
    defer { clean() }
    let files = try Files(folder)
    let seen = folder.appending(path: "seen")
    for (age, letter) in "abc".enumerated() {
      let file = try files.new()
      try file.write(Data(count: 100))
      try file.finish()
      try files.keepSeen(movedFrom: file.url, as: sha(letter))
      try FileManager.default.setAttributes(
        [.modificationDate: Date(timeIntervalSince1970: Double(1000 + age))],
        ofItemAtPath: seen.appending(path: sha(letter)).path)
    }
    files.boundSeen(to: 200)
    #expect(files.read(sha("a")) == nil && files.read(sha("b")) != nil)
    // The newest one is looked at now, however large it is.
    files.boundSeen(to: 1)
    #expect(files.read(sha("b")) == nil && files.read(sha("c")) != nil)
  }

  /// A photo is on the screen while its message goes, and moves from one folder to the other under whoever reads it.
  @Test func aFileThatMovesWhileItIsReadIsAlwaysThere() async throws {
    defer { clean() }
    let files = try Files(folder)
    for number in 0..<300 {
      let sha = String("\(number)".reversed()).padding(toLength: 64, withPad: "0", startingAt: 0)
      try files.keepOwn(Data("x".utf8), as: sha)
      let (reads, begun) = AsyncStream<Void>.makeStream()
      let reader = Task.detached {
        var isMissed = false
        while files.place(of: sha) != nil {
          isMissed = files.read(sha) == nil || isMissed
          begun.finish()
        }
        return isMissed
      }
      for await _ in reads {}
      files.showSent(sha)
      #expect(await reader.value == false)
      files.drop(sha)
    }
  }

  /// The disk takes 255 bytes, and such a letter takes two or three of them.
  @Test func aVeryLongNameIsCutOnTheDisk() throws {
    defer { clean() }
    let files = try Files(folder)
    for letter in ["é", "図", "a", "👩‍👩‍👧‍👦"] {
      let name = String(repeating: letter, count: 204) + ".pdf"
      let place = try files.viewerCopy(Data("x".utf8), named: name)
      #expect(place.pathExtension == "pdf" && place.lastPathComponent.hasPrefix(letter))
    }
    #expect(try files.viewerCopy(Data(), named: "plan.pdf").lastPathComponent == "plan.pdf")
  }
}

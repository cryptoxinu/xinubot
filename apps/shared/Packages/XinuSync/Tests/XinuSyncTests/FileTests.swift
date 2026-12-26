import Foundation
import Testing
import XinuPlatform
import XinuProtocol
import XinuSecurity
import XinuSigning
import XinuStore

@testable import XinuSync

/// What waits to be sent owns its files.
@MainActor @Suite struct FileTests {
  let daemon = FakeDaemon()
  let folder = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString)

  private func clean() { try? FileManager.default.removeItem(at: folder) }

  /// The names of the files that this device keeps for what it has not sent.
  private func kept() -> [String] {
    let all = FileManager.default.enumerator(at: folder, includingPropertiesForKeys: nil)
    return (all?.allObjects as? [URL] ?? []).filter { $0.path.contains("/files/") }
      .map(\.lastPathComponent).sorted()
  }

  @Test func aMessageArrivesWithItsFileAfterThePhotoIsGone() async throws {
    defer { clean() }
    await daemon.add(thread: plainThread())
    let device = try await Device(daemon, id: "dev_1", mirror: FolderVault(folder: folder))
    let workspace = try await device.open()
    await daemon.turn { $0.unreachable = .noInternet }
    let photo = folder.appending(path: "photo.jpg")
    let bytes = Data((0..<200_000).map { UInt8(truncatingIfNeeded: $0 &* 31) })
    try bytes.write(to: photo)
    let block = try await workspace.attach(
      Data(contentsOf: photo), name: "photo.jpg", mediaType: "image/jpeg")
    try await workspace.send([.attachment(block)], in: thread)
    try FileManager.default.removeItem(at: photo)
    await workspace.close()
    #expect(await daemon.uploads == 0)

    let again = device.relaunched()
    await again.client.start()
    guard case .open(let later) = again.client.phase else {
      Issue.record("not open")
      return
    }
    #expect(kept() == [block.blob])
    await daemon.turn { $0.unreachable = nil }
    await later.retry()
    try await eventually("it arrives") { await daemon.messages.count == 1 }
    #expect(await daemon.messages.first?.blocks == [.attachment(block)])
    #expect(await daemon.blob(block.blob) == bytes)
    try await eventually("nothing waits") { try await later.store.outbox().isEmpty }
    try await eventually("the copy goes with it") { kept().isEmpty }
    // Its bytes come from the daemon now, and only over a link that is live.
    try await eventually("live") { later.link.isLive }
    #expect(try await later.blob(block.blob) == bytes)
    await later.close()
  }

  @Test func aFileStaysWhileAnythingUnsentNamesIt() async throws {
    defer { clean() }
    await daemon.add(thread: plainThread())
    let device = try await Device(daemon, id: "dev_1", mirror: FolderVault(folder: folder))
    let workspace = try await device.open()
    await daemon.turn { $0.unreachable = .noInternet }
    await workspace.pauseSync()
    let block = try await workspace.attach(Data("one".utf8), name: "a", mediaType: "text/plain")
    try await workspace.send([.attachment(block)], in: thread)
    try await workspace.send([.attachment(block)], in: thread)
    let items = try await workspace.store.outbox()
    try await workspace.outbox.discard(items[0].id)
    #expect(kept() == [block.blob])
    // The unsent text names it too.
    await workspace.ownerState.type(
      UnsentText(text: "", ranges: [], attachments: [block]), in: thread)
    try await workspace.outbox.discard(items[1].id)
    #expect(kept() == [block.blob])
    await workspace.ownerState.type(unsent("without it"), in: thread)
    await workspace.close()
    let again = device.relaunched()
    await again.client.start()
    #expect(kept().isEmpty)
    if case .open(let later) = again.client.phase { await later.close() }
  }

  /// The same way on a Mac. Neither the copy that waits nor the one that was fetched lies open there.
  @Test func onAMacTheFilesLieSealed() async throws {
    defer { clean() }
    await daemon.add(thread: plainThread())
    let vault = FolderVault(folder: folder, key: Data(repeating: 5, count: 32))
    let device = try await Device(daemon, id: "dev_1", mirror: vault)
    let workspace = try await device.open()
    await daemon.turn { $0.unreachable = .noInternet }
    let word = Data("canary-7431 ".utf8)
    let bytes = (0..<20_000).reduce(into: Data()) { all, _ in all.append(word) }
    func liesOpen() -> Bool {
      let all = FileManager.default.enumerator(at: folder, includingPropertiesForKeys: nil)
      // SQLite takes its journal away at any moment.
      return (all?.allObjects as? [URL] ?? []).contains {
        (try? Data(contentsOf: $0))?.range(of: word) != nil
      }
    }
    let block = try await workspace.attach(bytes, name: "a.txt", mediaType: "text/plain")
    try await workspace.send([.attachment(block)], in: thread)
    #expect(kept() == [block.blob] && !liesOpen())
    await daemon.turn { $0.unreachable = nil }
    await workspace.retry()
    try await eventually("it arrives whole") { await daemon.blob(block.blob) == bytes }
    try await eventually("the copy goes with it") { kept().isEmpty }
    try await eventually("live") { workspace.link.isLive }
    #expect(try await workspace.blob(block.blob) == bytes)
    #expect(count(in: "seen") == 1 && !liesOpen())
    await workspace.close()
  }

  /// How many files of any kind lie in the folder of that name.
  private func count(in name: String) -> Int {
    let all = FileManager.default.enumerator(at: folder, includingPropertiesForKeys: nil)
    return (all?.allObjects as? [URL] ?? []).count { $0.path.contains("/\(name)/") }
  }

  /// The way of a large file, which at no point lies in memory as a whole.
  @Test func aFileGoesFromTheDiskToTheDisk() async throws {
    defer { clean() }
    await daemon.add(thread: plainThread())
    let device = try await Device(daemon, id: "dev_1", mirror: FolderVault(folder: folder))
    let workspace = try await device.open()
    let source = folder.appending(path: "film.mov")
    let bytes = Data((0..<5_000_000).map { UInt8(truncatingIfNeeded: $0 &* 31 &+ $0 >> 9) })
    try bytes.write(to: source)
    let block = try await workspace.attach(
      contentsOf: source, name: "film.mov", mediaType: "video/quicktime")
    #expect(block.blob == sha256Hex(bytes) && block.size == bytes.count)
    #expect(kept() == [block.blob] && count(in: "coming") == 0)
    try FileManager.default.removeItem(at: source)
    try await workspace.send([.attachment(block)], in: thread)
    try await eventually("it arrives") { await daemon.blob(block.blob) == bytes }
    try await eventually("the copy goes with it") { kept().isEmpty }
    #expect(try await workspace.blob(block.blob) == bytes)
    #expect(count(in: "coming") == 0 && count(in: "seen") == 1)
    // From here on it is on this device.
    await daemon.turn { $0.unreachable = .noInternet }
    #expect(try await workspace.blob(block.blob) == bytes)
    await workspace.close()
  }

  @Test func whatIsRefusedLeavesNothingBehind() async throws {
    defer { clean() }
    let device = try await Device(daemon, id: "dev_1", mirror: FolderVault(folder: folder))
    let workspace = try await device.open()
    let source = folder.appending(path: "large")
    try Data().write(to: source)
    let file = try FileHandle(forWritingTo: source)
    try file.truncate(atOffset: UInt64(Workspace.largestFile + 1))
    try file.close()
    await #expect(throws: WorkspaceError.tooLarge) {
      _ = try await workspace.attach(contentsOf: source, name: "a", mediaType: "text/plain")
    }
    // It grew after it was looked at.
    #expect(try workspace.store.keepOwnFile(contentsOf: source, atMost: 1000) == nil)
    let sha = sha256Hex(Data("what was asked for".utf8))
    await daemon.keep(Data("something else".utf8), as: sha)
    await #expect(throws: WorkspaceError.wrongBytes) { try await workspace.blob(sha) }
    await #expect(throws: (any Error).self) { try await workspace.blob(sha256Hex(Data())) }
    #expect(kept().isEmpty && count(in: "coming") == 0 && count(in: "seen") == 0)
    await workspace.close()
  }

  /// A store in memory sends its files as well.
  @Test func aFileGoesWithoutADisk() async throws {
    await daemon.add(thread: plainThread())
    let device = try await Device(daemon, id: "dev_1")
    let workspace = try await device.open()
    let block = try await workspace.attach(Data("one".utf8), name: "a", mediaType: "text/plain")
    let source = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString)
    defer { try? FileManager.default.removeItem(at: source) }
    try Data("two".utf8).write(to: source)
    let other = try await workspace.attach(contentsOf: source, name: "b", mediaType: "text/plain")
    try await workspace.send([.attachment(block), .attachment(other)], in: thread)
    try await eventually("it arrives") { await daemon.messages.count == 1 }
    #expect(await daemon.blob(block.blob) == Data("one".utf8))
    #expect(await daemon.blob(other.blob) == Data("two".utf8))
    #expect(try await workspace.blob(other.blob) == Data("two".utf8))
    await workspace.close()
  }

  /// Sending and emptying the field are one step, so an end of the app between them loses no word.
  @Test func theFieldIsEmptiedWithTheSameStep() async throws {
    await daemon.add(thread: plainThread())
    let device = try await Device(daemon, id: "dev_1")
    let workspace = try await device.open()
    await workspace.pauseSync()
    await workspace.ownerState.type(unsent("a long thought"), in: thread)
    for _ in 0..<OutboxLimits.items {
      try await workspace.store.enqueue(
        Mutation(kind: .other, route: "POST /pause"), id: UUID(), at: Date().millis)
    }
    await #expect(throws: OutboxError.full) { try await workspace.say("a long thought") }
    #expect(try await workspace.store.composer(thread).text.text == "a long thought")
  }

  @Test func aMessageThatIsTooLongIsRefusedInPlainWords() async throws {
    await daemon.add(thread: plainThread())
    let device = try await Device(daemon, id: "dev_1")
    let workspace = try await device.open()
    let long = String(repeating: "a", count: Workspace.largestMessage)
    await workspace.ownerState.type(unsent(long), in: thread)
    await #expect(throws: WorkspaceError.messageTooLong(Workspace.largestMessage)) {
      try await workspace.say(long)
    }
    #expect(try await workspace.store.composer(thread).text.text == long)
    // A daemon with a lower limit names it.
    await daemon.turn { $0.largestMessage = 1000 }
    try await workspace.say(String(repeating: "b", count: 1000))
    try await eventually("refused") { try await workspace.store.outbox().first?.state == .refused }
    #expect(try await workspace.store.outbox().first?.maxBytes == 1000)
    #expect(await daemon.messages.isEmpty)
  }
}

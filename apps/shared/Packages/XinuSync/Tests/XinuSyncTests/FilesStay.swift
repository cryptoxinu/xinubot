import Foundation
import Testing
import XinuPlatform
import XinuProtocol
import XinuStore

@testable import XinuSync

/// What becomes of the files of a message on this device, before and after it is sent.
@MainActor @Suite struct FilesStay {
  let daemon = FakeDaemon()
  let folder = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString)

  private func clean() { try? FileManager.default.removeItem(at: folder) }

  private func open() async throws -> Workspace {
    await daemon.add(thread: plainThread())
    return try await Device(daemon, id: "dev_1", mirror: FolderVault(folder: folder)).open()
  }

  private func pictures(_ count: Int, _ workspace: Workspace) async throws -> [AttachmentBlock] {
    var files: [AttachmentBlock] = []
    for number in 0..<count {
      files.append(
        try await workspace.attach(
          Data("picture \(number)".utf8), name: "\(number).jpg", mediaType: "image/jpeg"))
    }
    return files
  }

  /// They are shown from this device. Fetching them would cost the connection a second time.
  @Test func whatWasSentIsNeverFetched() async throws {
    defer { clean() }
    let workspace = try await open()
    let files = try await pictures(12, workspace)
    try await workspace.send(files.map(MessageBlock.attachment), in: thread)
    try await eventually("it arrives") { try await workspace.store.outbox().isEmpty }
    for file in files { _ = try await workspace.unaskedBlob(file.blob) }
    #expect(await daemon.seen.count { $0.method == "GET" && $0.path.hasPrefix("/blobs/") } == 0)
    // And they go with a purge that names the message alone.
    let message = try #require(await daemon.messages.first)
    await daemon.append(
      .purgeApplied(
        PurgeApplied(
          n: 1, tombstoneId: "tmb_1", refs: [message.id, "blob:9d1f0c", "evt:1"], seqs: [])),
      in: nil)
    try await eventually("they are gone") { await workspace.ownFile(files[0].blob) == nil }
    for file in files { #expect(await workspace.ownFile(file.blob) == nil) }
    await workspace.close()
  }

  /// A message that waits for its files can take a day. Until then no other device offers its words.
  @Test func theWordsOfAMessageOnItsWayAreOfferedNowhere() async throws {
    defer { clean() }
    let workspace = try await open()
    let files = try await pictures(1, workspace)
    let typed = UnsentText(text: "look at this", ranges: [], attachments: files)
    await workspace.ownerState.type(typed, in: thread)
    func offered() async -> String? {
      let value = await daemon.state["unsent:\(thread)"]?.value
      return value.flatMap { Lenient.decode($0) as UnsentText? }?.text
    }
    try await eventually("others see it") { await offered() == "look at this" }
    await daemon.turn { $0.line.isHeld = true }
    try await workspace.send(
      [.attachment(files[0]), .text(TextBlock(text: "look at this", inputKind: .typed))],
      in: thread, typed: typed)
    try await eventually("on its way") { await daemon.line.begun == 1 }
    try await eventually("nobody sees it now") { await offered()?.isEmpty != false }
    #expect(await daemon.messages.isEmpty)
    await daemon.letFilesGo()
    try await eventually("it arrives") { await daemon.messages.count == 1 }
    await workspace.close()
  }

  /// In one step, so that an app that ends in between has it in one of the two places.
  @Test func takingBackPutsItIntoTheComposerAtOnce() async throws {
    defer { clean() }
    let workspace = try await open()
    await workspace.pauseSync()
    let files = try await pictures(2, workspace)
    try await workspace.send(
      files.map(MessageBlock.attachment) + [.text(TextBlock(text: "look", inputKind: .typed))],
      in: thread)
    await workspace.ownerState.type(unsent("and this"), in: thread)
    let store = workspace.store
    let item = try #require(try await store.outbox().first)
    #expect(try await store.takeBack(item.id, into: thread))
    let back = try await store.composer(thread).text
    #expect(back.text == "look\nand this" && back.attachments == files)
    #expect(try await store.outbox().isEmpty)
    #expect(files.allSatisfy { store.file($0.blob) != nil })
    #expect(try await !store.takeBack(item.id, into: thread))
    await workspace.close()
  }

  /// A photo that was read while the owner typed goes to what stands there now, and takes no word away.
  @Test func aFileIsAddedToWhatIsThereNow() async throws {
    defer { clean() }
    let workspace = try await open()
    let files = try await pictures(2, workspace)
    await workspace.ownerState.type(unsent("newer words"), in: thread)
    try await workspace.ownerState.add(files[0], in: thread)
    try await workspace.ownerState.add(files[1], in: thread)
    let now = try await workspace.store.composer(thread).text
    #expect(now.text == "newer words" && now.attachments == files)
    await workspace.close()
  }
}

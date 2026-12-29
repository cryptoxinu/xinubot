import Foundation
import Testing
import XinuPlatform
import XinuProtocol

@testable import XinuMac

@Suite struct MacFilesTests {
  @Test func concurrentSearchesTakeTurns() async {
    let desk = MacFiles(vault: MemoryVault())
    let (events, record) = AsyncStream<Int>.makeStream()
    await withTaskGroup(of: Void.self) { tasks in
      for n in 0..<10 {
        tasks.addTask {
          await desk.inTurn { _ in
            record.yield(n)
            await Task.yield()
            record.yield(n)
          }
        }
      }
    }
    record.finish()
    var order = [Int]()
    for await event in events { order.append(event) }
    #expect(order.count == 20)
    for i in stride(from: 0, to: order.count, by: 2) {
      #expect(order[i] == order[i + 1])
    }
  }

  @Test func macFilesSwitchStartsOffAndPathsAreNotCandidates() async throws {
    let desk = MacFiles(vault: MemoryVault())
    #expect(try await desk.selected("a") == nil)
    let request = MacFileRequest(
      askId: "question", selection: "none", space: "personal", what: .send, ref: "../other")
    let (reply, data) = await desk.answer(request, device: "a")
    #expect(reply.reason == .off)
    #expect(data == nil)
    #expect(try await desk.choose([], spaces: [], device: "a") == .null)
  }

  @Test func macFilesNeverRead() async throws {
    // `resolvingSymlinksInPath` leaves the link `/var` in the path, and a file is read through no link at all.
    let real = try #require(
      realpath(FileManager.default.temporaryDirectory.path(percentEncoded: false), nil))
    defer { free(real) }
    let root = URL(filePath: String(cString: real), directoryHint: .isDirectory)
      .appendingPathComponent(UUID().uuidString)
    let work = root.appendingPathComponent("Office")
    let fm = FileManager.default
    try fm.createDirectory(at: work, withIntermediateDirectories: true)
    defer { try? fm.removeItem(at: root) }
    let folders = [MacFolder(url: root, space: "personal"), MacFolder(url: work, space: "work")]
    let names = [
      ".env", ".hidden", "Library", "Archive.backupbundle", "Photos.photoslibrary", "Test.app",
      "Desk.vmwarevm", "Secrets.kdbx", "keys.pem", "id_rsa", "passwords.csv", "token.json",
      "Signing.p12", "private.key", "secret.pfx", "System.keychain-db", "Bank.1pux", "copy.vmdk",
      "wallet.crt", "Backups.backupdb",
    ]
    var indexed = [URL]()
    for i in 0..<200 {
      let url = root.appendingPathComponent("Box\(i)/" + names[i % names.count] + "/garden.txt")
      try fm.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
      try Data("private".utf8).write(to: url)
      indexed.append(url)
      #expect(!MacFolder.allows(url, space: "personal", folders: folders))
    }
    #expect(
      MacSearch.collect(indexed, words: ["garden"], space: "personal", folders: folders).matches
        .isEmpty)
    let letter = work.appendingPathComponent("garden.txt")
    try Data("draft".utf8).write(to: letter)
    try fm.createSymbolicLink(
      at: root.appendingPathComponent("garden-link"), withDestinationURL: letter)
    #expect(!MacFolder.allows(letter, space: "personal", folders: folders))
    #expect(
      !MacFolder.allows(
        root.appendingPathComponent("garden-link"), space: "personal", folders: folders))
    let found = MacSearch.collect([], words: ["garden"], space: "work", folders: folders)
    #expect(found.namesOnly)
    let match = try #require(found.matches.first?.1)
    #expect(try MacSearch.bytes(letter, expected: match) == Data("draft".utf8))
    let withdrawn = MacFiles.Candidate(
      file: letter, match: match, space: "work", selection: "former", device: "a")
    let desk = MacFiles(vault: MemoryVault())
    #expect(try await desk.bytesIfAllowed(withdrawn) == nil)
    try Data("later".utf8).write(to: letter, options: .atomic)
    #expect(throws: (any Error).self) { try MacSearch.bytes(letter, expected: match) }
  }

  @Test func cloudMustBeChosenByName() {
    for name in ["CloudStorage", "Mobile Documents"] {
      let root = ["/", "home", "library", name.lowercased(), "cloud"]
      #expect(!MacFolder.visible(root + ["letter"], selected: ["/", "home"]))
      #expect(!MacFolder.visible(root + ["letter"], selected: Array(root.dropLast())))
      #expect(MacFolder.visible(root + ["letter"], selected: root))
    }
  }
}

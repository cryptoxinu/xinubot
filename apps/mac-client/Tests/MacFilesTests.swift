import Foundation
import Testing
import XinuPlatform
import XinuProtocol

@testable import XinuMac

@Suite struct MacFilesTests {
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

  @Test func macFilesNeverRead() throws {
    let root = FileManager.default.temporaryDirectory.resolvingSymlinksInPath()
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

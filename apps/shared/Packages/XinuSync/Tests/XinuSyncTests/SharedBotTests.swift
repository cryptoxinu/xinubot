import Foundation
import Testing

@testable import XinuSync

/// What opens the page of a shared bot, and what does not.
@Suite struct SharedBotTests {
  private func link(_ text: String) -> AppLink? { URL(string: text).flatMap { AppLink($0) } }

  @Test func bothSchemesLeadToTheSameBot() throws {
    let one = try #require(link("xinu://share/bot/AXNo_Yj-9"))
    #expect(one.url.absoluteString == "xinu://share/bot/AXNo_Yj-9")
    #expect(link("xinubot://share/bot/AXNo_Yj-9") == one)
    #expect(link("XINU://SHARE/bot/AXNo_Yj-9") == one)
    #expect(AppLink(one.url) == one)
  }

  @Test func theTextForTheMacIsTheLinkItself() async throws {
    guard case .sharedBot(let source)? = link("xinubot://share/bot/AXNo") else {
      Issue.record("It is no shared bot")
      return
    }
    let text = try await source.text()
    #expect(text == "xinu://share/bot/AXNo")
  }

  @Test(arguments: [
    "xinu://share/bot/", "xinu://share/bot", "xinu://share/bot/AX/No", "xinu://share/skill/AXNo",
    "xinu://share/bot/AX%2FNo", "xinu://share/bot/AX%20No", "xinu://share/bot/AX.No",
    "xinu://share/bot/AXNo?then=sign", "xinu://share/bot/AXNo#sign", "xinu://a@share/bot/AXNo",
    "xinu://a:b@share/bot/AXNo", "xinu://share:80/bot/AXNo", "xinu://share.example.com/bot/AXNo",
    "https://share/bot/AXNo", "file:///share/bot/AXNo",
  ])
  func anotherFormIsNoSharedBot(_ text: String) {
    #expect(link(text) == nil)
  }

  /// The short scheme is for a shared bot alone, so no other page opens by it.
  @Test(arguments: ["xinu://thread/thr_1", "xinu://mac", "xinu://rooms", "xinu://join/AXNo"])
  func theShortSchemeOpensNothingElse(_ text: String) {
    #expect(link(text) == nil)
  }

  @Test func aLinkHasALimit() {
    let most = String(repeating: "A", count: SharedBotLink.longest)
    #expect(link("xinu://share/bot/\(most)") != nil)
    #expect(link("xinu://share/bot/\(most)A") == nil)
  }

  // MARK: Files

  private func withFile(
    _ data: Data, named name: String = "Airfare.xinubot", _ work: (URL) async throws -> Void
  ) async throws {
    let folder = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString)
    try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
    defer { try? FileManager.default.removeItem(at: folder) }
    let file = folder.appending(path: name)
    try data.write(to: file)
    try await work(file)
  }

  /// An address that comes in a notice leads to no file. Only the system opens one.
  @Test func onlyAFileOfThisKindOpensAndNeverByAnAddress() throws {
    let file = URL(filePath: "/Volumes/None/Airfare.xinubot")
    #expect(AppLink(file) == nil)
    #expect(AppLink.opening(file: file) == .sharedBot(.file(file)))
    #expect(AppLink.opening(file: URL(filePath: "/Volumes/None/Airfare.XinuBot")) != nil)
    #expect(AppLink.opening(file: URL(filePath: "/Volumes/None/Airfare.json")) == nil)
    let remote = try #require(URL(string: "https://example.com/Airfare.xinubot"))
    #expect(AppLink.opening(file: remote) == nil)
  }

  @Test func aFileIsReadWholeAndStaysWhereItIs() async throws {
    try await withFile(Data(#"{"kind":"xinu-bot"}"#.utf8)) { file in
      let text = try await SharedBotSource.file(file).text()
      #expect(text == #"{"kind":"xinu-bot"}"#)
      #expect(FileManager.default.fileExists(atPath: file.path(percentEncoded: false)))
    }
  }

  @Test func aFileHasALimit() async throws {
    try await withFile(Data(repeating: 97, count: SharedBotFile.longest)) { file in
      let text = try await SharedBotSource.file(file).text()
      #expect(text.count == SharedBotFile.longest)
    }
    for count in [SharedBotFile.longest + 1, 3 * SharedBotFile.longest + 1] {
      try await withFile(Data(repeating: 97, count: count)) { file in
        await #expect(throws: SharedBotFile.Problem.tooLarge) {
          try await SharedBotSource.file(file).text()
        }
      }
    }
  }

  @Test func whatIsNoTextCannotBeRead() async throws {
    for data in [Data(), Data([0xff, 0xfe, 0xfd])] {
      try await withFile(data) { file in
        await #expect(throws: SharedBotFile.Problem.unreadable) {
          try await SharedBotSource.file(file).text()
        }
      }
    }
    await #expect(throws: SharedBotFile.Problem.unreadable) {
      try await SharedBotSource.file(FileManager.default.temporaryDirectory).text()
    }
  }
}

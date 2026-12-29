import Foundation
import HelperTestSupport
import Testing
import XinuProtocol
import XinuSigning

@testable import HelperCore

@Suite("texts.store") struct TextStoreTests {
  let w: TextWorld
  init() throws {
    w = try TextWorld()
    w.texts.chat(samChat, ["+1 (212) 555-0101"])
    w.texts.chat("group-1", [sam, kim], group: true)
  }

  @Test func theWordsOfAnArchiveAreReadAndNothingIsGuessed() throws {
    let long = String(repeating: "Grüße 👋 ", count: 40)
    for words in ["The door code is 4821", long] {
      let archive = InventedTexts.archive(words)
      #expect(StyledText.words(archive) == words)
      // Cut anywhere, it is no text, and never half of one.
      for end in stride(from: 0, to: archive.count - 3, by: 7) {
        #expect(StyledText.words(archive.prefix(end)) == nil)
      }
    }
    var wrong = InventedTexts.archive("abc")
    let size = try #require(wrong.lastRange(of: Data([0x2B, 0x03]))).upperBound - 1
    for lie: UInt8 in [0x7F, 0x81, 0x82, 0x83, 0xFF] {
      wrong[size] = lie
      #expect(StyledText.words(wrong) == nil)
    }
    #expect(StyledText.words(Data("bplist00NSString".utf8)) == nil)
  }

  @Test func aTextIsFoundByItsWordsHoweverItIsWritten() throws {
    let at = w.now
    w.texts.text("Dinner at six", in: samChat, from: sam, at: at - 5000)
    w.texts.text(
      nil, in: samChat, from: sam, at: at - 4000,
      .init(archive: InventedTexts.archive("The door code is 4821")))
    w.texts.text("Which DOOR, and what Códe?", in: "group-1", at: at - 3000)
    func found(_ text: String, _ chat: String? = nil) throws -> [String] {
      try w.store.search(.init(text: text, chat: chat, after: nil, before: nil, limit: 10)).messages
        .map(\.text)
    }
    #expect(try found("door code") == ["Which DOOR, and what Códe?", "The door code is 4821"])
    #expect(try found("code door", samChat) == ["The door code is 4821"])
    // What means something to a database is a word like any other.
    #expect(try found("%") == [] && found("' OR 1=1 --") == [])
    #expect(code { try found(" ") } == .invalidArgument)
    #expect(code { try found("door", "nobody") } == .notFound)
  }

  @Test func whatCameWithATextIsNamedAndTapbacksAreNone() throws {
    let at = w.now
    w.texts.text(
      "\u{FFFC}", in: samChat, from: sam, at: at - 4000,
      .init(file: ("IMG_1.heic", "image/heic", 2048)))
    w.texts.text(
      nil, in: samChat, from: sam, at: at - 3000,
      .init(isVoice: true, file: ("Audio Message.caf", "audio/x-caf", 900)))
    w.texts.text("Liked “Dinner”", in: samChat, from: sam, at: at - 2000, .init(tapback: 2001))
    w.texts.text(nil, in: samChat, from: sam, at: at - 1000, .init(archive: Data([1, 2, 3])))
    let all = try w.store.history(.init(chat: samChat, before: nil, limit: 10)).messages
    #expect(all.map(\.text) == ["", "", TextStore.unreadable])
    #expect(all.map { $0.notRead.map(\.kind) } == [[.image], [.voiceNote], []])
    #expect(all[0].notRead[0].name == "IMG_1.heic" && all[0].notRead[0].size == 2048)
    #expect(all[0].sender == sam && all[0].members == [sam] && all[0].at == at - 4000)
  }

  @Test func theNewestStandWithTheOldestOfThemFirst() throws {
    for n in 1...5 { w.texts.text("n\(n)", in: samChat, at: w.now - 10_000 + n * 1000) }
    func said(_ before: Millis?, _ limit: Int) throws -> [String] {
      try w.store.history(.init(chat: samChat, before: before, limit: limit)).messages.map(\.text)
    }
    #expect(try said(nil, 2) == ["n4", "n5"])
    #expect(try said(w.now - 7000, 10) == ["n1", "n2"])
  }

  @Test func aChatIsFoundByExactlyItsPeople() throws {
    w.texts.text("a", in: samChat, at: w.now - 2000)
    w.texts.text("b", in: "group-1", at: w.now - 1000)
    func found(_ p: TextChatsParams) throws -> [String] { try w.store.chats(p).chats.map(\.chat) }
    #expect(try found(.init(handles: nil, chat: nil, limit: 10)) == ["group-1", samChat])
    #expect(try found(.init(handles: ["+1 212 555 0101"], chat: nil, limit: 10)) == [samChat])
    #expect(try found(.init(handles: [kim, sam], chat: nil, limit: 10)) == ["group-1"])
    #expect(try found(.init(handles: [kim], chat: nil, limit: 10)) == [])
    #expect(try found(.init(handles: [], chat: nil, limit: 10)) == [])
    #expect(try found(.init(handles: nil, chat: "group-1", limit: 10)) == ["group-1"])
    #expect(try w.store.chats(.init(handles: nil, chat: "group-1", limit: 1)).chats[0].group)
  }

  @Test func whatIsNewComesOnceAndAnotherStoreBeginsAnew() throws {
    w.texts.text("before", in: samChat, from: sam, at: w.now - 5000)
    let begin = try w.store.newSince(.init(cursor: .null, limit: 10))
    #expect(begin.items.isEmpty && !begin.reset)
    w.texts.text("one", in: samChat, from: sam, at: w.now)
    w.texts.text("two", in: samChat, from: sam, at: w.now)
    let first = try w.store.newSince(.init(cursor: .value(begin.cursor), limit: 1))
    #expect(first.items.map(\.text) == ["one"])
    // Its chat is not written yet, so the place stays before it.
    let late = w.texts.text("three", in: samChat, from: sam, at: w.now, .init(isJoined: false))
    let second = try w.store.newSince(.init(cursor: .value(first.cursor), limit: 10))
    #expect(second.items.map(\.text) == ["two"])
    w.texts.place(late, in: samChat, at: w.now)
    let third = try w.store.newSince(.init(cursor: .value(second.cursor), limit: 10))
    #expect(third.items.map(\.text) == ["three"])
    #expect(try w.store.newSince(.init(cursor: .value(third.cursor), limit: 10)).items.isEmpty)

    let other = try InventedTexts()
    other.chat(samChat, [sam])
    for n in 1...9 { other.text("old \(n)", in: samChat, from: sam, at: w.now) }
    let there = TextStore(path: other.path, clock: w.host.clock)
    let again = try there.newSince(.init(cursor: .value(third.cursor), limit: 10))
    #expect(again.reset && again.items.isEmpty)
    #expect(try there.newSince(.init(cursor: .value("x"), limit: 10)).reset)
  }

  /// An edit changes the row that was read already. Its new words are found and its old ones are not, and it is no new text.
  @Test func anEditedTextIsReadAsItIsNow() throws {
    let id = w.texts.text("Dinner at six", in: samChat, from: sam, at: w.now)
    let place = try w.store.newSince(.init(cursor: .null, limit: 10)).cursor
    w.texts.edit(id, "Dinner at eight")
    func found(_ text: String) throws -> [String] {
      try w.store.search(.init(text: text, chat: nil, after: nil, before: nil, limit: 10)).messages
        .map(\.text)
    }
    #expect(try found("dinner") == ["Dinner at eight"] && found("six").isEmpty)
    let all = try w.store.history(.init(chat: samChat, before: nil, limit: 10)).messages
    #expect(all.map(\.text) == ["Dinner at eight"] && all.first?.id == id)
    #expect(try w.store.newSince(.init(cursor: .value(place), limit: 10)).items.isEmpty)
  }

  @Test func readingChangesNothingAndAnUnknownStoreIsRefused() async throws {
    w.texts.text("a", in: samChat, from: sam, at: w.now)
    let line = try w.store.open()
    #expect(throws: HelperFailure.self) { try line.each("DELETE FROM message") { _ in true } }
    #expect(w.texts.count == 1)

    let none = TextStore(path: w.texts.path + "-none", clock: w.host.clock)
    #expect(code { try none.open() } == .notFound)
    let closed = try InventedTexts()
    try FileManager.default.setAttributes([.posixPermissions: 0], ofItemAtPath: closed.path)
    #expect(
      code { try TextStore(path: closed.path, clock: w.host.clock).open() } == .permissionMissing)
    let other = try TextWorld(
      tables: "CREATE TABLE message (ROWID INTEGER PRIMARY KEY, body TEXT);")
    #expect(try await other.state().reading == .unknownLayout)
    #expect(code { try other.store.newSince(.init(cursor: .null, limit: 1)) } == .unsupported)
  }

  @Test func theDigestIsTheSameAsInTheDaemon() {
    // `daemon/test/texts/members.test.ts` has the same line.
    #expect(
      membersDigest(["Kim@Home.example", "+1 (212) 555-0101", sam])
        == sha256Hex("+12125550101\nkim@home.example"))
  }
}

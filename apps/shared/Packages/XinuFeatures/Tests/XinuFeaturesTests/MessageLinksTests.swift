import CoreGraphics
import Foundation
import ImageIO
import SwiftUI
import Testing
import UniformTypeIdentifiers
import XinuCards
import XinuProtocol
import XinuStore
import XinuSync

@testable import Look
@testable import XinuCardsTesting
@testable import XinuFeatures

@MainActor @Suite struct MessageLinksTests {
  private static let now = Date(timeIntervalSince1970: 1_798_800_000)
  private static let path = "/messages/msg_tents/links"
  private let host = HarnessHost()

  private func message(
    _ text: String = "Light ones are [here](https://example.org/tents).",
    id: MessageId = "msg_tents",
    role: MessageRecord.Role = .bot, checkpoint: Bool? = nil, age: TimeInterval = 3600
  ) -> MessageRecord {
    MessageRecord(
      id: id, threadId: "thr_here", role: role, source: role == .owner ? .owner : .bot,
      blocks: [.text(TextBlock(text: text, checkpoint: checkpoint))], origin: .agent,
      createdAt: Millis((Self.now.timeIntervalSince1970 - age) * 1000))
  }

  private func answer(_ cards: [MessageLinkCard]) throws {
    host.answers[Self.path] = try JSONEncoder().encode(MessageLinksAnswer(cards: cards))
  }

  private let tents = MessageLinkCard(
    url: "https://example.org/tents", title: "Light tents for two", site: "The tent shop")

  private func read(_ model: MessagePages, _ message: MessageRecord) async {
    await model.read(message, from: host, now: { Self.now }, pause: .zero)
  }

  /// Below the words and what is said about them, above the message's own cards, and with no room of its own.
  @Test func theRowStandsBelowItsMessage() {
    var content = ThreadContent()
    content.messages = [
      message("See https://example.org/a", id: "m1", role: .owner), message(id: "m2"),
      message("Nothing to open here.", id: "m3"),
    ]
    let items = Timeline.spaced(Timeline.rows(content))
    #expect(items.map(\.id).dropFirst() == ["m1", "m2", "links m2", "m3"])
    #expect(items[3].space == 0)
    #expect(items[4].space == Space.sender, "the next message follows the one before it")
    #expect(MessagePages.areNamed(in: message(role: .peer)))
    #expect(!MessagePages.areNamed(in: message(checkpoint: true)))
  }

  @Test func aMessageIsAskedForOnceAndByItsIdAlone() async throws {
    try answer([tents])
    let model = MessagePages()
    await read(model, message())
    await read(model, message())
    #expect(host.asked == [Self.path])
    #expect(model.pages.map(\.preview.title) == ["Light tents for two"])
    #expect(model.pages.map(\.preview.host) == ["example.org"])
    #expect(model.pages.map(\.preview.line) == ["The tent shop"])
    #expect(host.browsed.isEmpty)
  }

  /// The host makes the cards after the bot has its answer.
  @Test func aNewMessageIsAskedForASecondTime() async throws {
    try answer([])
    let model = MessagePages()
    await read(model, message(age: 5))
    #expect(host.asked.count == 2)
    #expect(model.pages.isEmpty)
    await read(model, message(age: 5))
    #expect(host.asked.count == 2)
  }

  @Test func withoutAConnectionNothingIsAskedAndWhatWasShownStays() async throws {
    try answer([tents])
    let model = MessagePages()
    host.link = .noInternet
    await read(model, message())
    #expect(host.asked.isEmpty && model.pages.isEmpty)
    host.link = .live
    await read(model, message())
    #expect(model.pages.count == 1)
    host.link = .noInternet
    await read(model, message())
    #expect(host.asked.count == 1 && model.pages.count == 1)
  }

  @Test func aFailedTryLeavesTheLinksAndIsMadeAgain() async throws {
    let model = MessagePages()
    await read(model, message())
    #expect(model.pages.isEmpty)
    try answer([tents])
    await read(model, message())
    #expect(host.asked.count == 2 && model.pages.count == 1)
  }

  @Test func anOldMessageHasNoCardsToAskFor() async throws {
    try answer([tents])
    let model = MessagePages()
    await read(model, message(age: 25 * 3600))
    #expect(host.asked.isEmpty && model.pages.isEmpty)
  }

  /// As after a purge: a card must not go on naming what the message no longer says.
  @Test func wordsThatGoTakeTheirCardsAlong() async throws {
    try answer([tents])
    let model = MessagePages()
    await read(model, message())
    #expect(model.pages.count == 1)
    host.link = .noInternet
    await read(model, message("Removed. See https://example.org/other"))
    #expect(model.pages.isEmpty)
  }

  /// A page chooses its title and the name of its site, so the true site stands beside them.
  @Test func aPageCannotPassForAnother() throws {
    let posing = MessageLinkCard(
      url: "https://example.org/x", title: "Sign in\u{202E}", site: "Your bank")
    let page = try #require(NamedPage(posing))
    #expect(page.preview.host == "example.org")
    #expect(!page.preview.title.unicodeScalars.contains("\u{202E}"))
    let bare = MessageLinkCard(url: "https://example.org/x", title: "", site: "example.org")
    #expect(NamedPage(bare)?.preview.title == "example.org")
    #expect(NamedPage(bare)?.preview.line == "")
    for url in ["file:///etc/hosts", "javascript:alert(1)", "tel:112", ""] {
      #expect(NamedPage(MessageLinkCard(url: url, title: "A", site: "B")) == nil, "\(url)")
    }
  }

  /// A tap shows the address. Only the sheet opens the page.
  @Test func aTapOpensNothingYet() throws {
    let stage = Stage(host: host, catalog: Catalog(registrations))
    let page = try #require(NamedPage(tents))
    stage.follow(page.preview.url)
    #expect(stage.link?.url == page.preview.url)
    #expect(host.browsed.isEmpty)
  }

  @Test(arguments: [DynamicTypeSize.large, .accessibility1, .accessibility5])
  func theLargestLettersFitTheNarrowestPhone(size: DynamicTypeSize) throws {
    let page = try #require(NamedPage(tents))
    let found = AddedHyphens.look(at: LinkCard(page.preview) {}, width: 320, size: size)
    #expect(found.texts >= 2, "The title and the site must be drawn.")
    #expect(found.hyphens == 0 && found.cut == 0)
    #expect(Size.linkCardLargest <= 320 - 2 * Space.chatSide || Size.target != Size.touch)
  }

  #if os(macOS)
    @Test func voiceOverReadsATitleAndTheTrueSite() async throws {
      try answer([tents])
      let stage = Stage(host: host, catalog: Catalog(registrations))
      let shown = message()
      await read(MessagePages.on(stage, shown.id), shown)
      let heard = Heard(MessageLinks(message: shown, stage: stage, now: { Self.now }))
      let card = heard.words.first { $0.contains("Light tents for two") }
      #expect(card?.contains("example.org") == true, "\(heard.all)")
    }
  #endif

  @Test(arguments: [false, true]) func pictures(largest: Bool) throws {
    // The Mac has letters of its own, which its window tests draw.
    guard !largest || Size.target == Size.touch else { return }
    let long = MessageLinkCard(
      url: "https://a-long-name-of-a-site.example.com/x",
      title: "How to choose a tent that keeps two people dry in the wind", site: "Outdoors")
    let pages = try [tents, long].map { try #require(NamedPage($0)) }
    let picture = Image(decorative: try Self.drawing(640, 320), scale: 1)
    let icon = Image(decorative: try Self.drawing(64, 64), scale: 1)
    let width: CGFloat = largest ? 320 : 393
    for scheme in [ColorScheme.light, .dark] {
      let row = LinkCardRow {
        LinkCard(pages[0].preview, picture: picture, icon: icon) {}
        LinkCard(pages[1].preview) {}
      }
      let page = row.padding(Space.chatSide).frame(width: width)
        .fixedSize(horizontal: false, vertical: true).background(Tint.canvas)
        .environment(\.glassIsSolid, true).environment(\.colorScheme, scheme)
        .environment(\.locale, Locale(identifier: "en_GB"))
        .dynamicTypeSize(largest ? .accessibility5 : .large)
      let image = try #require(WindowPicture.take(page, scheme))
      #expect(image.width == Int(width))
      #expect(CGFloat(image.height) > Size.linkPicture)
      #expect(!CardHarness.isOneColour(image))
      let device = Size.target == Size.touch ? "phone" : "mac"
      let size = largest ? "largest" : "usual"
      let file = "\(device)-\(size)-\(scheme == .dark ? "dark" : "light").png"
      Testing.Attachment.record(image, named: "message-links-\(file)", as: .png)
      try Self.save(image, file)
    }
  }

  private static func drawing(_ width: Int, _ height: Int) throws -> CGImage {
    let space = try #require(CGColorSpace(name: CGColorSpace.sRGB))
    let context = try #require(
      CGContext(
        data: nil, width: width, height: height, bitsPerComponent: 8, bytesPerRow: 0, space: space,
        bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue))
    context.setFillColor(CGColor(srgbRed: 0.45, green: 0.62, blue: 0.5, alpha: 1))
    context.fill(CGRect(x: 0, y: 0, width: width, height: height))
    context.setFillColor(CGColor(srgbRed: 0.95, green: 0.8, blue: 0.4, alpha: 1))
    context.fill(CGRect(x: width / 4, y: 0, width: width / 2, height: height / 2))
    return try #require(context.makeImage())
  }

  /// Beside the other pictures of screens, for whoever looks at a run.
  private static func save(_ image: CGImage, _ file: String) throws {
    guard let shelf = LookPicture.Shelf.asked else { return }
    let folder = shelf.folder.appending(path: "screen/XinuFeatures/message-links")
    try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
    let url = folder.appending(path: file)
    let destination = try #require(
      CGImageDestinationCreateWithURL(url as CFURL, UTType.png.identifier as CFString, 1, nil))
    CGImageDestinationAddImage(destination, image, nil)
    try #require(CGImageDestinationFinalize(destination))
  }
}

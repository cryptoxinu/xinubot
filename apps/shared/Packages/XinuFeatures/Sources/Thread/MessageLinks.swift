import Look
import SwiftUI
import XinuCards
import XinuCompat
import XinuProtocol

/// A page that the host has read, as it may be shown: nothing of it is taken from the words of the bot.
struct NamedPage: Equatable, Identifiable {
  let preview: LinkPreview
  let icon: Sha256?
  let picture: Sha256?
  var id: URL { preview.id }

  init?(_ card: MessageLinkCard) {
    guard let url = URL(string: card.url), WebLink.isAllowed(url) else { return nil }
    let host = WebLink(url).host
    let (title, site) = (MarkedText.legible(card.title), MarkedText.legible(card.site))
    // A page can call itself anything, so the true name of its site always stands there too.
    preview = LinkPreview(
      url: url, title: title.isEmpty ? host : title, line: site == host ? "" : site, host: host)
    (icon, picture) = (card.icon, card.picture)
  }
}

/// The pages of one message. The host is asked with the id of the message and never with an address, and it opens
/// nothing for the question. What was shown stays while the app is open, also without a connection.
@MainActor @Observable final class MessagePages {
  private(set) var pages: [NamedPage] = []
  @ObservationIgnored private var words = ""
  @ObservationIgnored private var isSettled = false

  /// So long the host keeps the card of a page. An older message has none, and nobody asks for them.
  private static let life: TimeInterval = 24 * 60 * 60
  /// The host makes the cards after the bot has its pages, one after the other.
  private static let making: TimeInterval = 60

  static func on(_ stage: Stage, _ message: MessageId) -> MessagePages {
    stage.lasting("links.\(message)") { MessagePages() }
  }

  nonisolated static func areNamed(in message: MessageRecord) -> Bool {
    switch message.role {
    case .bot, .peer: words(of: message).contains("://")
    default: false
    }
  }

  nonisolated private static func words(of message: MessageRecord) -> String {
    message.blocks.compactMap {
      if case .text(let text) = $0, text.checkpoint != true { text.text } else { nil }
    }
    .joined(separator: "\n")
  }

  /// Asks once for each message, and a second time for one that has only just come.
  func read(
    _ message: MessageRecord, from host: any StageHost, now: () -> Date,
    pause: Duration = .seconds(5)
  ) async {
    let words = Self.words(of: message)
    // Words that were taken out of the message take their cards along.
    if words != self.words { (self.words, pages, isSettled) = (words, [], false) }
    let age = now().timeIntervalSince(Date(millis: message.createdAt))
    guard !isSettled, host.link.isLive, age < Self.life else { return }
    do {
      try await ask(message.id, host)
      if age < Self.making {
        try await Task.sleep(for: pause)
        guard host.link.isLive else { return }
        try await ask(message.id, host)
      }
      isSettled = true
    } catch {
      // The links in the words work without cards. They are asked for again when the link is back.
    }
  }

  private func ask(_ message: MessageId, _ host: any StageHost) async throws {
    let answer = try JSONDecoder().decode(
      MessageLinksAnswer.self, from: await host.read("/messages/\(message)/links"))
    let new = answer.cards.compactMap(NamedPage.init)
    if new != pages { pages = new }
  }
}

/// The cards below a message of a bot. Without any it takes no room.
struct MessageLinks: View {
  private let message: MessageRecord
  private let stage: Stage
  private let now: () -> Date
  private let model: MessagePages

  init(message: MessageRecord, stage: Stage, now: @escaping () -> Date) {
    self.message = message
    self.stage = stage
    self.now = now
    model = MessagePages.on(stage, message.id)
  }

  var body: some View {
    VStack(alignment: .leading, spacing: 0) {
      if !model.pages.isEmpty {
        LinkCardRow {
          ForEach(model.pages) { NamedPageCard(page: $0, stage: stage) }
        }
        .padding(.top, Space.s)
        .accessibilityElement(children: .contain)
        .accessibilityLabel(Text("Pages in this message"))
        .accessibilityIdentifier("message.links")
      }
    }
    .frame(maxWidth: .infinity, alignment: .leading)
    .task(id: Asked(message: message, isLive: stage.host.link.isLive)) {
      await model.read(message, from: stage.host, now: now)
    }
  }

  private struct Asked: Equatable {
    let message: MessageRecord
    let isLive: Bool
  }
}

/// One page. Its pictures come from the host by their digest, and a card without them is whole too.
struct NamedPageCard: View {
  let page: NamedPage
  let stage: Stage
  @State private var picture: Image?
  @State private var icon: Image?

  var body: some View {
    // The owner sees the whole address before the page opens.
    LinkCard(page.preview, picture: picture, icon: icon) { stage.follow(page.preview.url) }
      .task(id: Wanted(page: page, isLive: stage.host.link.isLive)) {
        if icon == nil { icon = await load(page.icon, Size.linkIcon) }
        if picture == nil { picture = await load(page.picture, Size.linkCardLargest) }
      }
  }

  private struct Wanted: Equatable {
    let page: NamedPage
    let isLive: Bool
  }

  /// Also without a connection: a picture that was seen lies on this device.
  private func load(_ sha: Sha256?, _ side: CGFloat) async -> Image? {
    guard let sha, let data = try? await stage.host.unaskedBlob(sha) else { return nil }
    return await Compat.talkPicture(data, longest: Int(side) * 3)?.image
  }
}

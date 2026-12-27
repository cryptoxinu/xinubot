import SwiftUI

/// What a page says about itself. The host sends it with the message; the phone loads nothing from the web.
public struct LinkPreview: Sendable, Equatable, Identifiable {
  public let url: URL
  public let title: String
  public let line: String
  public let host: String
  public var id: URL { url }

  public init(url: URL, title: String, line: String, host: String) {
    self.url = url
    self.title = title
    self.line = line
    self.host = host
  }
}

/// One page as a card: its picture, its title, two lines and the site.
public struct LinkCard: View {
  private let link: LinkPreview
  private let picture: Image?
  private let open: () -> Void

  public init(_ link: LinkPreview, picture: Image? = nil, open: @escaping () -> Void) {
    self.link = link
    self.picture = picture
    self.open = open
  }

  public var body: some View {
    Button(action: open) {
      VStack(alignment: .leading, spacing: 0) {
        if let picture {
          picture.resizable().scaledToFill()
            .frame(width: Size.linkCard, height: Size.linkPicture).clipped()
        }
        VStack(alignment: .leading, spacing: 0) {
          Text(verbatim: link.title).font(Letters.second.medium).lineLimit(1)
          Text(verbatim: link.line).font(Letters.detail).foregroundStyle(Tint.text2)
            .lineLimit(2, reservesSpace: true).padding(.top, Space.hair)
          HStack(spacing: Space.paragraph) {
            SiteIcon(link.host)
            Text(address: link.host).font(Letters.small).foregroundStyle(Tint.text2)
          }
          .padding(.top, Space.ten)
        }
        .padding(
          EdgeInsets(top: Space.m, leading: Space.card, bottom: Space.card, trailing: Space.card))
      }
      .foregroundStyle(Tint.ink)
      .multilineTextAlignment(.leading)
      .frame(width: Size.linkCard, alignment: .leading)
      .clipped(to: .card).ground(.card)
    }
    .buttonStyle(RowStyle())
    .accessibilityElement(children: .combine)
    .accessibilityAddTraits(.isLink)
  }
}

/// Link cards beside each other. They scroll to the edge of the screen, past the sides of the talk.
public struct LinkCardRow<Cards: View>: View {
  private let cards: Cards

  public init(@ViewBuilder cards: () -> Cards) { self.cards = cards() }

  public var body: some View {
    ScrollView(.horizontal) {
      HStack(alignment: .top, spacing: Space.ten) { cards }
        .padding(.vertical, Space.s).scrollTargetLayout()
    }
    .contentMargins(.horizontal, Space.chatSide, for: .scrollContent)
    .scrollTargetBehavior(.viewAligned).scrollIndicators(.hidden).scrollClipDisabled()
    .padding(.horizontal, -Space.chatSide).padding(.vertical, -Space.s)
  }
}

/// A document: its first page on paper, and below it the file.
public struct PagePreview<Row: View>: View {
  private let page: Image
  private let row: Row

  public init(page: Image, @ViewBuilder row: () -> Row) {
    self.page = page
    self.row = row()
  }

  public var body: some View {
    VStack(spacing: 0) {
      let shape = UnevenRoundedRectangle(
        topLeadingRadius: Self.top, bottomLeadingRadius: Space.tight,
        bottomTrailingRadius: Space.tight, topTrailingRadius: Self.top)
      Tint.paper
        .overlay(alignment: .top) { page.resizable().scaledToFill() }
        .frame(height: Size.paper).clipShape(shape)
        .overlay { shape.strokeBorder(Tint.paperLine, lineWidth: Size.line) }
        .accessibilityHidden(true)
      row.padding(
        EdgeInsets(top: Corner.tile, leading: Space.ten, bottom: Space.m, trailing: Space.ten))
    }
    .padding([.horizontal, .top], Space.tight)
    .frame(maxWidth: Size.document)
    .background(Tint.bubble, in: .rect(cornerRadius: Corner.card))
  }

  private static var top: CGFloat { Corner.card - Space.tight + 1 }
}

/// The name of a file with its kind and size.
public struct FileWords: View {
  private let title: AttributedString
  private let name: String?
  private let line: AttributedString
  private let isWhole: Bool
  @Environment(\.dynamicTypeSize) private var textSize

  /// The tile takes its letters from `name`. Pass nil when the tile stands above the words.
  /// A whole title is never cut.
  public init(
    _ title: AttributedString, name: String?, line: AttributedString, isWhole: Bool = false
  ) {
    self.title = title
    self.name = name
    self.line = line
    self.isWhole = isWhole
  }

  public var body: some View {
    HStack(spacing: Space.m) {
      if let name { FileTile(name: name, mime: "") }
      VStack(alignment: .leading, spacing: Space.hair) {
        Text(title).exactly().font(Letters.message.medium).foregroundStyle(Tint.ink)
          .lineLimit(lines).truncationMode(.middle)
        Text(line).font(Letters.small).foregroundStyle(Tint.text2)
          .lineLimit(lines.map { $0 * 2 })
      }
      .frame(maxWidth: .infinity, alignment: .leading)
    }
    .accessibilityElement(children: .combine)
  }

  /// One line of the largest letters holds half a word.
  private var lines: Int? { isWhole ? nil : textSize.isAccessibilitySize ? 3 : 1 }
}

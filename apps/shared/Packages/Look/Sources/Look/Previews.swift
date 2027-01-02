import SwiftUI
import XinuCompat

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

/// One page as a card: its picture, its title, up to two lines about it and the site. The Mac leaves the lines out.
public struct LinkCard: View {
  private let link: LinkPreview
  private let picture: Image?
  private let icon: Image?
  private let open: () -> Void
  @Environment(\.dynamicTypeSize) private var textSize

  public init(
    _ link: LinkPreview, picture: Image? = nil, icon: Image? = nil, open: @escaping () -> Void
  ) {
    self.link = link
    self.picture = picture
    self.icon = icon
    self.open = open
  }

  public var body: some View {
    let isLargest = textSize.isAccessibilitySize
    let width = isLargest ? Size.linkCardLargest : Size.linkCard
    Button(action: open) {
      VStack(alignment: .leading, spacing: 0) {
        if let picture {
          picture.resizable().scaledToFill()
            .frame(width: width, height: Size.linkPicture).clipped()
            .accessibilityHidden(true)
        }
        VStack(alignment: .leading, spacing: 0) {
          // One line of the largest letters holds half a word.
          Text(verbatim: link.title).font(Letters.second.medium).lineLimit(isLargest ? 4 : 1)
          if !link.line.isEmpty, Compat.isPhone {
            Text(verbatim: link.line).font(Letters.detail).foregroundStyle(Tint.text2)
              .lineLimit(isLargest ? 4 : 2).padding(.top, Space.hair)
          }
          // The sites of cards beside each other stand on one line.
          Spacer(minLength: Space.ten)
          HStack(spacing: Space.paragraph) {
            siteIcon
            Text(address: link.host).font(Letters.small).foregroundStyle(Tint.text2)
          }
        }
        .padding(
          EdgeInsets(top: Space.m, leading: Space.card, bottom: Space.card, trailing: Space.card))
      }
      .foregroundStyle(Tint.ink)
      .multilineTextAlignment(.leading)
      .frame(width: width, alignment: .leading)
      .frame(maxHeight: .infinity, alignment: .top)
      .clipped(to: .card).ground(.card)
    }
    .buttonStyle(RowStyle())
    .accessibilityElement(children: .combine)
    .accessibilityAddTraits(.isLink)
    .accessibilityHint("Shows the address before it opens")
  }

  @ViewBuilder private var siteIcon: some View {
    if let icon {
      icon.resizable().scaledToFit().frame(width: Size.linkIcon, height: Size.linkIcon)
        .clipShape(.rect(cornerRadius: Corner.siteIcon)).accessibilityHidden(true)
    } else {
      SiteIcon(link.host)
    }
  }
}

/// Link cards beside each other. They scroll to the edge of the screen, past the sides of the talk.
public struct LinkCardRow<Cards: View>: View {
  private let cards: Cards

  public init(@ViewBuilder cards: () -> Cards) { self.cards = cards() }

  public var body: some View {
    ScrollView(.horizontal) {
      HStack(alignment: .top, spacing: Space.ten) { cards }
        .fixedSize(horizontal: false, vertical: true)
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

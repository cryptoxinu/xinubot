import SwiftUI
import XinuCompat

/// An icon on a pale square: the kind of a thing, never the picture of an item.
public struct Tile: View {
  private let symbol: String
  private let isSmall: Bool

  public init(_ symbol: String, isSmall: Bool = false) {
    self.symbol = symbol
    self.isSmall = isSmall
  }

  public var body: some View {
    let side = isSmall ? Size.tileSmall : Size.tile
    Image(systemName: symbol).font(isSmall ? Letters.wordSymbol : Letters.tileSymbol)
      .dynamicTypeSize(...DynamicTypeSize.xxxLarge)
      .foregroundStyle(Tint.ink)
      .frame(width: side, height: side)
      .ground(isSmall ? .tileSmall : .tile)
      .accessibilityHidden(true)
  }
}

/// A routine or an idea carries a picture letter of its own, with no ground.
public struct EmojiTile: View {
  private let emoji: String

  public init(_ emoji: String) { self.emoji = emoji }

  public var body: some View {
    Text(verbatim: emoji).font(Letters.emoji).dynamicTypeSize(...DynamicTypeSize.xxxLarge)
      .frame(width: Size.tile, height: Size.tile)
      .accessibilityHidden(true)
  }
}

/// The colour of a file's kind.
public enum FileKind: Sendable {
  case pdf, words, sheet, picture, other

  public init(name: String, mime: String) {
    let ending = name.split(separator: ".").last.map { $0.lowercased() } ?? ""
    self =
      switch ending {
      case "pdf": .pdf
      case "doc", "docx", "pages", "txt", "md", "rtf": .words
      case "xls", "xlsx", "csv", "numbers", "tsv": .sheet
      case _ where mime.hasPrefix("image/"): .picture
      case _ where mime == "application/pdf": .pdf
      default: .other
      }
  }

  var ground: Color {
    switch self {
    case .pdf: Color(red: 0.9, green: 0.28, blue: 0.3)
    case .words: Color(red: 0.18, green: 0.43, blue: 0.87)
    case .sheet: Color(red: 0.11, green: 0.51, blue: 0.29)
    case .picture, .other: Color(red: 0.55, green: 0.56, blue: 0.6)
    }
  }
}

/// A file as a small page with the letters of its kind.
public struct FileTile: View {
  private let kind: FileKind
  private let letters: String

  public init(name: String, mime: String) {
    kind = FileKind(name: name, mime: mime)
    let ending = name.split(separator: ".").last.map(String.init) ?? ""
    letters = ending.count <= 4 && ending != name ? ending.uppercased() : "FILE"
  }

  public var body: some View {
    Text(verbatim: letters).font(Letters.fileKind).tracking(Self.wider)
      .dynamicTypeSize(.large)
      .foregroundStyle(Color.white)
      .padding(.bottom, Space.ten)
      .frame(width: Self.size.width, height: Self.size.height, alignment: .bottom)
      .background(kind.ground, in: .rect(cornerRadius: Corner.fileKind))
      .accessibilityHidden(true)
  }

  private static var size: CGSize { CGSize(width: Compat.grown(34), height: Compat.grown(40)) }
  private static let wider: CGFloat = 0.3
}

/// The first letter of a site on a colour of its own, where the site has sent no icon.
public struct SiteIcon: View {
  private let host: String

  public init(_ host: String) { self.host = host }

  public var body: some View {
    Text(verbatim: Self.letter(host)).font(Letters.siteLetter).dynamicTypeSize(.large)
      .foregroundStyle(Color.white)
      .frame(width: Self.side, height: Self.side)
      .background(Self.ground(host), in: .rect(cornerRadius: Corner.siteIcon))
      .accessibilityHidden(true)
  }

  private static var side: CGFloat { Size.linkIcon }

  nonisolated static func letter(_ host: String) -> String {
    let name = host.hasPrefix("www.") ? String(host.dropFirst(4)) : host
    return name.first.map { String($0).uppercased() } ?? "?"
  }

  /// White has 4.5 to 1 on each of them.
  nonisolated private static let grounds: [UInt32] = [
    0x337354, 0x8A4D2B, 0x2B669E, 0x9E2E4D, 0x545C6B, 0x735C1A,
  ]

  static func ground(_ host: String) -> Color { Color(rgb: rgb(host)) }

  nonisolated static func rgb(_ host: String) -> UInt32 {
    let sum = host.unicodeScalars.reduce(UInt32(7)) { ($0 &* 31) &+ $1.value }
    return grounds[Int(sum) % grounds.count]
  }
}

/// A card of a page, two of them across: an icon, a mark of the state, a name and a line.
public struct PageCard<Mark: View>: View {
  private let symbol: String
  private let title: LocalizedStringKey
  private let line: String
  private let isWhole: Bool
  private let id: String
  private let mark: Mark
  private let action: () -> Void
  @Environment(\.dynamicTypeSize) private var textSize

  /// `isWhole`: an address stands in the line, so it takes as many lines as it needs, as every line of large letters does.
  public init(
    _ symbol: String, _ title: LocalizedStringKey, line: String, isWhole: Bool = false, id: String,
    action: @escaping () -> Void, @ViewBuilder mark: () -> Mark = { EmptyView() }
  ) {
    self.symbol = symbol
    self.title = title
    self.line = line
    self.isWhole = isWhole
    self.id = id
    self.mark = mark()
    self.action = action
  }

  public var body: some View {
    Button(action: action) {
      VStack(alignment: .leading, spacing: 0) {
        HStack {
          Image(systemName: symbol).font(Letters.tileSymbol).symbolRenderingMode(.monochrome)
            .dynamicTypeSize(...DynamicTypeSize.xxxLarge)
          Spacer(minLength: 0)
          mark
        }
        .frame(minHeight: Size.key)
        Text(title).font(Letters.message.semibold).padding(.top, Space.card)
        Text(address: line).font(Letters.detail).foregroundStyle(Tint.text2)
          .padding(.top, Space.hair)
          .lineLimit(isWhole || textSize.isAccessibilitySize ? nil : 2)
          .multilineTextAlignment(.leading)
        Spacer(minLength: 0)
      }
      .foregroundStyle(Tint.ink)
      .padding(.horizontal, Space.l).padding(.vertical, Space.card)
      .frame(maxWidth: .infinity, minHeight: Size.pageCard, alignment: .topLeading)
      .ground(.card)
    }
    .buttonStyle(RowStyle())
    .accessibilityElement(children: .combine)
    .accessibilityIdentifier(id)
  }
}

/// The cards of a page, two across, or below each other when the letters are too large for that.
public struct PageCards<Content: View>: View {
  private let content: Content
  @Environment(\.dynamicTypeSize) private var textSize

  public init(@ViewBuilder content: () -> Content) { self.content = content() }

  public var body: some View {
    LazyVGrid(columns: columns, spacing: Space.ten) { content }.padding(.horizontal, Space.l)
  }

  private var columns: [GridItem] {
    guard Compat.isPhone else {
      return [GridItem(.adaptive(minimum: Self.narrowest), spacing: Space.ten, alignment: .top)]
    }
    let column = GridItem(.flexible(), spacing: Space.ten, alignment: .top)
    return Array(repeating: column, count: textSize.isAccessibilitySize ? 1 : 2)
  }

  /// More than a third of the widest page, so that never more than two stand beside each other.
  private static var narrowest: CGFloat { Compat.grown(220) }
}

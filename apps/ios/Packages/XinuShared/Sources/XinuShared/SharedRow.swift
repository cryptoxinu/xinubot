import Look
import SwiftUI

/// One thing that was shared, as its owner sees it before it goes: what it is, and enough of it to know it again.
public struct SharedRow: View {
  private let item: SharedItem

  public init(item: SharedItem) { self.item = item }

  public var body: some View {
    HStack(alignment: .firstTextBaseline, spacing: Space.m) {
      Image(systemName: symbol).font(Letters.tileSymbol).foregroundStyle(Tint.text2)
        .accessibilityHidden(true)
      Text(words).font(Letters.note).foregroundStyle(Tint.ink).lineLimit(4)
        .frame(maxWidth: .infinity, alignment: .leading)
    }
    .padding(Space.card).ground(.card)
    .accessibilityElement(children: .combine).accessibilityIdentifier("shared.item")
  }

  /// An address is shown whole up to its end, for the last part can say where it really leads.
  private var words: String {
    switch item {
    case .text(let text): text
    case .link(let link): link.absoluteString
    case .file(let name, _, _): name
    }
  }

  private var symbol: String {
    switch item {
    case .text: "text.quote"
    case .link: "link"
    case .file(_, let type, _): type.hasPrefix("image/") ? "photo" : "doc"
    }
  }
}

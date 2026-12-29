import Look
import SwiftUI

/// One thing that was shared, as it will stand in the talk: what it is, and enough of it to know it again.
public struct SharedThing: View {
  private let item: SharedItem

  public init(_ item: SharedItem) { self.item = item }

  public var body: some View {
    Group {
      switch item {
      case .text(let text):
        Text(verbatim: text).font(Letters.second).lineLimit(6)
          .padding(.leading, Space.m)
          .overlay(alignment: .leading) { Capsule().fill(Tint.faint).frame(width: Size.quote) }
      case .link(let link):
        HStack(alignment: .firstTextBaseline, spacing: Space.ten) {
          SiteIcon(host(link)).alignmentGuide(.firstTextBaseline) { $0[.bottom] - Space.xs }
          VStack(alignment: .leading, spacing: Space.hair) {
            Text(verbatim: host(link)).font(Letters.row)
            // Its last part can say where it really leads, so a long one is cut in the middle.
            Text(verbatim: link.absoluteString).font(Letters.small).foregroundStyle(Tint.text2)
              .lineLimit(4).truncationMode(.middle)
          }
        }
      case .file(let name, let type, _):
        HStack(spacing: Space.m) {
          FileTile(name: name, mime: type)
          Text(verbatim: name).font(Letters.row).lineLimit(2).truncationMode(.middle)
        }
      }
    }
    .exactly().foregroundStyle(Tint.ink).multilineTextAlignment(.leading)
    .padding(Space.card).ground(.bubble)
    .accessibilityElement(children: .combine).accessibilityIdentifier("shared.item")
  }

  private func host(_ link: URL) -> String { link.host() ?? link.absoluteString }
}

/// Everything that goes together, on the side of the owner. What the owner says about it comes last, as in a talk.
public struct SharedThings: View {
  private let items: [SharedItem]
  private let comment: String

  public init(_ items: [SharedItem], comment: String = "") {
    self.items = items
    self.comment = comment
  }

  public var body: some View {
    VStack(alignment: .trailing, spacing: Space.s) {
      ForEach(Array(items.enumerated()), id: \.offset) { _, item in
        TalkSide(isOwner: true, isCard: true) { SharedThing(item) }
      }
      if !comment.isEmpty {
        TalkSide(isOwner: true) { Bubble(comment, from: .owner) }
          .accessibilityIdentifier("shared.comment")
      }
    }
    .frame(maxWidth: .infinity, alignment: .trailing)
  }
}

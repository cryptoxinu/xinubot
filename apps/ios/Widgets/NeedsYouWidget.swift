import Look
import SwiftUI
import WidgetKit
import XinuShared

/// The bots that wait for the owner, or "Nothing needs you".
struct NeedsYouWidget: Widget {
  var body: some WidgetConfiguration {
    StaticConfiguration(
      kind: "needs.you", provider: FileProvider<NeedsYou>(surface: .needsYou)
    ) { shown in
      WidgetPage(shown: shown) { NeedsYouPage(needs: $0) }
    }
    .configurationDisplayName("Needs You")
    .description("The bots that wait for you.")
    .supportedFamilies([.systemSmall])
  }
}

private struct NeedsYouPage: View {
  let needs: NeedsYou
  /// So many have room.
  private static let most = 3

  var body: some View {
    if needs.entries.isEmpty {
      Text("Nothing needs you").font(Letters.row).foregroundStyle(Tint.ink)
    } else {
      VStack(alignment: .leading, spacing: Space.s) {
        ForEach(needs.entries.prefix(Self.most), id: \.bot.slug) { entry in
          HStack(spacing: Space.s) {
            AvatarFigure(entry.bot.face, state: .waiting)
              .frame(width: Size.Avatar.header, height: Size.Avatar.header)
              .accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 0) {
              Text(entry.bot.name).font(Letters.second.medium).foregroundStyle(Tint.ink)
              Text(words(entry.kind)).font(Letters.caption).foregroundStyle(Tint.text2)
            }
            .lineLimit(1)
          }
          .accessibilityElement(children: .combine)
        }
      }
    }
  }

  private func words(_ kind: NeedsYou.Kind) -> LocalizedStringKey {
    switch kind {
    case .approval: "Approval"
    case .question: "Question"
    case .draft: "Draft"
    case .other: "Needs you"
    }
  }
}

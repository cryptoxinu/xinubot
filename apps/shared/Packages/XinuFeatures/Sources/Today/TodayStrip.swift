import Look
import SwiftUI
import XinuCompat

/// The day in one line above the bots of the phone. It leads to the whole of it.
struct TodayStrip: View {
  let roster: RosterModel
  let open: () -> Void

  var body: some View {
    Button(action: open) {
      HStack(spacing: Space.m) {
        Tile("sun.max")
        TodayLine(roster: roster)
        Image(systemName: "chevron.right").font(Letters.chevron).foregroundStyle(Tint.text2)
          .accessibilityHidden(true)
      }
      .padding(Space.m).ground(.card)
    }
    .buttonStyle(RowStyle())
    .padding(.horizontal, Space.l).padding(.bottom, Space.l)
    .accessibilityElement(children: .combine).accessibilityIdentifier("strip.today")
  }
}

/// The same between the pinned bots and the others at the left of the Mac's window.
struct TodaySideRow: View {
  let roster: RosterModel
  let isOpen: Bool
  let open: () -> Void

  var body: some View {
    Button(action: open) {
      HStack(spacing: Space.ten) {
        Image(systemName: "sun.max").font(Letters.wordSymbol).foregroundStyle(Tint.ink)
          .frame(width: Size.Avatar.macRow).accessibilityHidden(true)
        TodayLine(roster: roster)
      }
      .padding(.horizontal, Space.ten).frame(minHeight: Size.Mac.row)
    }
    .buttonStyle(HoverStyle(.row, isOpen: isOpen))
    .padding(.horizontal, Space.s)
    .accessibilityElement(children: .combine).accessibilityIdentifier("roster.today")
    .accessibilityAddTraits(isOpen ? .isSelected : [])
  }
}

private struct TodayLine: View {
  let roster: RosterModel
  @Environment(\.dynamicTypeSize) private var textSize

  var body: some View {
    VStack(alignment: .leading, spacing: 0) {
      Text("Today").font(Compat.isPhone ? Letters.message.medium : Letters.row)
        .foregroundStyle(Tint.ink)
      if let today = roster.today.today {
        Text(verbatim: TodayWords.line(today, now: roster.workspace.now())).exactly()
          .font(Letters.second).foregroundStyle(Tint.text2)
          .lineLimit(textSize.isAccessibilitySize ? 3 : 1).contentTransition(.opacity)
      }
    }
    .frame(maxWidth: .infinity, alignment: .leading)
  }
}

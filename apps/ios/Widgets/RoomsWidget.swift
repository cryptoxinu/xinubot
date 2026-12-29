import AppIntents
import Look
import SwiftUI
import WidgetKit
import XinuShared

/// The things of the house that the owner uses most. A tap on one that goes on and off switches it, also while the phone
/// is locked. A tap on another opens the rooms.
struct RoomsSmall: Widget {
  var body: some WidgetConfiguration {
    StaticConfiguration(kind: "rooms.small", provider: RoomsProvider()) {
      RoomsWidgetPage(shown: $0, across: 1)
    }
    .configurationDisplayName("Rooms")
    .description("Four things at home.")
    .supportedFamilies([.systemSmall])
  }
}

struct RoomsMedium: Widget {
  var body: some WidgetConfiguration {
    StaticConfiguration(kind: "rooms.medium", provider: RoomsProvider()) {
      RoomsWidgetPage(shown: $0, across: 2)
    }
    .configurationDisplayName("Rooms")
    .description("Eight things at home.")
    .supportedFamilies([.systemMedium])
  }
}

struct RoomsProvider: TimelineProvider {
  typealias Entry = Shown<ShownHouse>
  private var file: FileProvider<ShownHouse> { FileProvider(surface: .house, example: .example) }

  func placeholder(in context: Context) -> Entry { file.placeholder(in: context) }
  func getSnapshot(in context: Context, completion: @escaping (Entry) -> Void) {
    file.getSnapshot(in: context, completion: completion)
  }
  func getTimeline(in context: Context, completion: @escaping (Timeline<Entry>) -> Void) {
    file.getTimeline(in: context) { completion(Self.timeline($0)) }
  }

  /// What went wrong stands there for a minute, and then again how things are.
  static func timeline(_ plain: Timeline<Entry>) -> Timeline<Entry> {
    guard let now = plain.entries.first, let content = now.content,
      let trouble = content.content.said(at: now.date)
    else { return plain }
    let after = Entry(date: trouble.until, content: content)
    let later = plain.entries.dropFirst().filter { $0.date > after.date }
    return Timeline(entries: [now, after] + later, policy: .never)
  }
}

private struct RoomsWidgetPage: View {
  let shown: Shown<ShownHouse>
  let across: Int

  var body: some View {
    WidgetFace(shown.content, now: shown.date) { house in
      let trouble = house.said(at: shown.date)
      let isOld = shown.content?.isOld(at: shown.date) == true
      VStack(alignment: .leading, spacing: Space.xs) {
        if house.parts.isEmpty {
          Text("No devices yet").font(Letters.row).foregroundStyle(Tint.ink)
        } else {
          GlanceGrid(house.parts, across: across, down: trouble != nil || isOld ? 3 : 4) { part in
            if part.act == .switches {
              Button(intent: SetPartIntent(SwitchEntity(part), on: !part.isOn)) { tile(part) }
                .buttonStyle(.plain)
            } else {
              tile(part)
            }
          }
        }
        if let trouble {
          Text(verbatim: trouble.words).font(Letters.caption).foregroundStyle(Tint.danger)
            .lineLimit(1).minimumScaleFactor(0.8)
        }
      }
    }
    .containerBackground(Tint.canvas, for: .widget)
    .widgetURL(URL(string: "xinubot://rooms"))
  }

  private func tile(_ part: ShownHouse.Part) -> some View {
    GlanceTile(part.name, line: part.line, symbol: part.symbol, look: part.look)
  }
}

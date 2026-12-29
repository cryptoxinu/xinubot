import Look
import SwiftUI
import XinuCards
import XinuProtocol
import XinuStore
import XinuSync

/// A talk or a screen that "Go to" can lead to. The bots stand above them in the same list.
struct GoPlace: Identifiable {
  let id: String
  let title: String
  let line: String
  /// Whom the talk is with. Nil for a screen.
  let bot: BotFace?
  let symbol: String
  let spot: Desk.Spot

  /// At most so many talks, the newest first. Whoever wants another one types more of its name.
  static let mostTalks = 8

  /// It looks in what this Mac holds.
  @MainActor static func found(
    _ search: String, in roster: RosterModel, hasRooms: Bool, hasScreen: (String) -> Bool
  ) -> [GoPlace] {
    let words = search.trimmingCharacters(in: .whitespaces)
    guard !words.isEmpty else { return [] }
    let talks = roster.threads.values
      .filter { !$0.isAside && $0.thread.title.localizedStandardContains(words) }
      .sorted { moment($0) > moment($1) }
      .prefix(mostTalks)
      .map { talk in
        let bot = roster.face(of: talk.id)
        return GoPlace(
          id: talk.id, title: talk.thread.title,
          line: "\(bot.name), \(Words.space(talk.thread.space))", bot: bot, symbol: "bubble",
          spot: .thread(talk.id))
      }
    return talks
      + screens(hasRooms: hasRooms, hasScreen: hasScreen)
      .filter { $0.title.localizedStandardContains(words) }
  }

  private static func moment(_ talk: ThreadSummary) -> Millis {
    talk.last?.createdAt ?? talk.thread.createdAt
  }

  static func screens(hasRooms: Bool, hasScreen: (String) -> Bool) -> [GoPlace] {
    var all = [
      screen("Needs you", "tray", .inbox), screen("Settings", "slider.horizontal.3", .page(.you)),
      screen("This Mac", "display", .page(.device)),
      screen("Rules", "checkmark.shield", .page(.rules(nil))),
      screen("Log", "list.bullet.rectangle", .page(.log)),
    ]
    if hasRooms { all.append(screen("Rooms", "square.split.2x2", .page(.rooms))) }
    for (title, symbol, surface) in [
      (String(localized: "Vault"), "lock", Desk.vault),
      (String(localized: "Routines"), "repeat", Desk.routines),
      (SystemWords.title, SystemWords.symbol, Desk.systems),
    ] where hasScreen(surface) {
      all.append(
        GoPlace(
          id: surface, title: title, line: String(localized: "Screen"), bot: nil, symbol: symbol,
          spot: .screen(SurfaceRoute(surface: surface))))
    }
    return all
  }

  private static func screen(
    _ title: LocalizedStringResource, _ symbol: String, _ spot: Desk.Spot
  ) -> GoPlace {
    GoPlace(
      id: "screen.\(symbol)", title: String(localized: title), line: String(localized: "Screen"),
      bot: nil, symbol: symbol, spot: spot)
  }
}

/// What "Go to" found beside the bots.
struct GoRows: View {
  let places: [GoPlace]
  let desk: Desk
  let done: () -> Void

  var body: some View {
    ForEach(places) { place in
      PickRow(
        Text(verbatim: place.title), line: Text(verbatim: place.line),
        isPicked: desk.spot == place.spot, id: "go.\(place.id)"
      ) {
        desk.go(place.spot)
        done()
      } picture: {
        if let bot = place.bot {
          Avatar(bot, size: Size.Avatar.macRow)
        } else {
          Tile(place.symbol)
        }
      } end: {
      }
    }
  }
}

extension RosterModel {
  /// Those with something new or something that waits, in the order of the list.
  var unread: [Entry] { (pinned + others).filter { $0.isUnread || !$0.needs.isEmpty } }
}

/// Says why the list is shorter, with the way back.
struct UnreadHead: View {
  let isEmpty: Bool
  let showAll: () -> Void

  var body: some View {
    VStack(spacing: Space.s) {
      HStack {
        Text("Unread only").font(Letters.small).foregroundStyle(Tint.text2)
        Spacer(minLength: Space.s)
        WordButton("Show all", id: "roster.unread.all", action: showAll)
      }
      if isEmpty {
        Text("Nothing new").font(Letters.second).foregroundStyle(Tint.text2)
          .padding(.top, Space.l)
      }
    }
    .padding(.horizontal, Space.page).padding(.vertical, Space.xs)
  }
}

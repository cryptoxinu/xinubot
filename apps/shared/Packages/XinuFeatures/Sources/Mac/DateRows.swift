import Look
import SwiftUI
import XinuCards
import XinuProtocol
import XinuSync

/// What stops on a day, and where it is renewed.
enum DateWords {
  /// From here on the Mac says it by itself, too.
  static func isSoon(_ date: DateRow, now: Date) -> Bool {
    Date(millis: date.at) < now.addingTimeInterval(14 * 24 * 60 * 60)
  }

  /// "In 3 days, 14 May 2027".
  static func day(_ date: DateRow, now: Date) -> String {
    let at = Date(millis: date.at)
    let words = at.formatted(date: .long, time: .omitted)
    let calendar = Calendar.current
    let days =
      calendar.dateComponents(
        [.day], from: calendar.startOfDay(for: now), to: calendar.startOfDay(for: at)
      ).day ?? 0
    switch days {
    case ..<0: return "Over since \(words)"
    case 0: return "Today, \(words)"
    case 1: return "Tomorrow, \(words)"
    case 2..<15: return "In \(days) days, \(words)"
    default: return words
    }
  }

  /// What no longer works from that day on. Nil for a kind that nobody here knows: its own sentence says enough.
  static func stops(_ kind: String) -> String? {
    switch kind {
    case "build": "The app on your phone opens no more."
    case "mac_profile", "certificate": "Xinu Host on your Mac starts no more."
    case "network_key": "Your devices no longer reach your Mac over the private network."
    case "membership": "No new version can be made for your devices."
    case "connection": "Your bots read nothing new there."
    case "relay_bill": "Our relay may stop."
    case "grant": "The bot asks again."
    case "restore_drill": "Nobody knows whether your backup can be put back."
    default: nil
    }
  }

  enum Way: Equatable {
    case place(Place)
    case surface(String)
    case link(URL)
  }

  /// Where it is renewed, if that can be done from here. The rest is done at the Mac.
  static func way(_ kind: String) -> (words: String, way: Way)? {
    switch kind {
    case "connection": ("Open Connections", .surface(ConnectionsSurface.id))
    case "relay_bill": ("Open Connection", .place(.connection))
    case "grant": ("Look at your permissions", .place(.rules(nil)))
    case "build", "certificate", "mac_profile": ("Look for a new version", .place(.update))
    case "membership":
      URL(string: "https://developer.apple.com/account").map { ("Open Apple’s page", .link($0)) }
    default: nil
    }
  }
}

/// Days on which something stops, the next one first, each with one button to where it is renewed.
struct DateRows: View {
  let dates: [DateRow]
  let now: Date
  /// Those that come up within two weeks are marked.
  let isSoon: Bool
  let go: (Place) -> Void
  @Environment(\.openURL) private var openURL

  var body: some View {
    if !dates.isEmpty {
      VStack(alignment: .leading, spacing: 0) {
        GroupLabel(isSoon ? "Soon" : "Dates")
        ForEach(Array(dates.enumerated()), id: \.offset) { _, date in row(date) }
      }
      .frame(maxWidth: .infinity, alignment: .leading)
    }
  }

  private func row(_ date: DateRow) -> some View {
    VStack(alignment: .leading, spacing: Space.xs) {
      VStack(alignment: .leading, spacing: Space.xs) {
        Text(MarkedText.attributed(date.name)).font(Letters.message.medium).foregroundStyle(
          Tint.ink)
        if isSoon {
          Label(DateWords.day(date, now: now), systemImage: "exclamationmark.circle")
            .font(Letters.second.medium).foregroundStyle(Tint.ink)
        } else {
          Text(verbatim: DateWords.day(date, now: now)).font(Letters.second)
            .foregroundStyle(Tint.text2)
        }
        Text(
          MarkedText.attributed(
            [DateWords.stops(date.kind), date.action].compactMap(\.self).joined(separator: " "))
        )
        .font(Letters.second).foregroundStyle(Tint.text2)
      }
      .fixedSize(horizontal: false, vertical: true).accessibilityElement(children: .combine)
      if let (words, way) = DateWords.way(date.kind) {
        WordButton("\(words)", .ink, id: "mac.date.\(date.kind)") { open(way) }
      }
    }
    .padding(.horizontal, Space.page).padding(.vertical, Space.s)
  }

  private func open(_ way: DateWords.Way) {
    switch way {
    case .place(let place): go(place)
    case .surface(let id): go(.surface(SurfaceRoute(surface: id)))
    case .link(let url): openURL(url)
    }
  }
}

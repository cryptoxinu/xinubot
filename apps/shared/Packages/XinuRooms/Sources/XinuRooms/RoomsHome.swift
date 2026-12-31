import Look
import SwiftUI
import XinuCompat
import XinuPlatform
import XinuProtocol
import XinuSync

/// Whether this phone says when its owner comes home and leaves. The place stays on the phone.
public struct RoomsHome: View {
  private let desk: HomeDesk
  @Environment(\.dynamicTypeSize) private var textSize

  private let houses: [HouseElsewhere]
  public init(desk: HomeDesk, houses: [HouseElsewhere] = []) {
    self.desk = desk
    self.houses = houses
  }

  public var body: some View {
    ScrollView { content.padding(.bottom, Space.xl) }
      .accessibilityIdentifier("home")
      .onAppear { desk.look() }
  }

  /// Without the bars around it.
  var content: some View {
    VStack(alignment: .leading, spacing: Space.l) {
      Text("When I am home").titleLetters().foregroundStyle(Tint.ink)
        .accessibilityAddTraits(.isHeader)
      Text(verbatim: PresenceWords.lead(desk)).font(Letters.lead).foregroundStyle(Tint.ink)
        .fixedSize(horizontal: false, vertical: true).accessibilityIdentifier("home.state")
      if let more = PresenceWords.more(desk) {
        Text(verbatim: more).font(Letters.second).foregroundStyle(Tint.text2)
          .fixedSize(horizontal: false, vertical: true).accessibilityIdentifier("home.more")
      }
      if !houses.isEmpty {
        Text("This iPhone watches one house at a time. Choose the house you’re in now.")
          .font(Letters.second).foregroundStyle(Tint.text2)
        ForEach(houses, id: \.id) { house in
          WordButton(
            .ink, id: "home.remote.\(house.id)",
            action: {
              Task { await desk.turnOn(home: house.id) }
            }
          ) {
            Text(
              verbatim: desk.home == house.id && desk.isOn
                ? "Watching \(house.name)" : "I’m at \(house.name)")
          }.disabled(desk.isBusy)
        }
      }
      acts
      Text(verbatim: PresenceWords.stays).font(Letters.small).foregroundStyle(Tint.text2)
        .fixedSize(horizontal: false, vertical: true)
    }
    .frame(maxWidth: .infinity, alignment: .leading)
    .padding(.horizontal, Space.page).padding(.top, Space.xxl)
  }

  private var acts: some View {
    // At the largest letters two acts have no room beside each other.
    let row =
      textSize.isAccessibilitySize
      ? AnyLayout(VStackLayout(alignment: .leading, spacing: Space.s))
      : AnyLayout(HStackLayout(spacing: Space.l))
    return row {
      if PresenceWords.needsSettings(desk) {
        Pill("Open Settings", id: "home.settings") { desk.openSettings() }
      } else if !desk.isOn {
        Pill("I am home now", symbol: "house", id: "home.here") { turnOn() }
      }
      if desk.isOn {
        if desk.works { WordButton("Home is here now", .ink, id: "home.here") { turnOn() } }
        WordButton("Turn off", id: "home.off") { Task { await desk.turnOff() } }
      }
    }
    .disabled(desk.isBusy)
  }

  private func turnOn() { Task { await desk.turnOn() } }
}

/// What the page says of each state.
@MainActor private enum PresenceWords {
  static let stays =
    "Your location stays on this iPhone. Your server hears which house you chose and whether you’re there."

  static func lead(_ desk: HomeDesk) -> String {
    if desk.isBusy { return "Finding out where this iPhone is…" }
    guard desk.isOn else {
      return desk.permission == .refused
        ? "This iPhone may not see where it is."
        : "Rooms can do things when you leave and when you come home, like turning off the lights."
    }
    guard desk.works else { return "This iPhone cannot see you come and go yet." }
    return switch desk.word {
    case .home: "You are home."
    case .away: "You are away."
    case .unknown, nil: "This iPhone says when you leave and when you come home."
    }
  }

  static func more(_ desk: HomeDesk) -> String? {
    guard !desk.isBusy else { return nil }
    switch desk.trouble {
    case .notFound: return "This iPhone did not find out where it is. Try again near a window."
    case .notKept: return "This iPhone could not keep that. Try again."
    case nil: break
    }
    switch desk.permission {
    case .refused: return "Allow it in Settings, under Location: “Always” and “Precise Location”."
    case .rough:
      return "It knows only roughly where it is. Turn on “Precise Location” in Settings."
    case .whileOpen where desk.isOn:
      return
        "It may look only while Xinu Bot is open. Choose “Always” in Settings, under Location."
    case .whileOpen, .unasked, .always: break
    }
    guard desk.isOn else {
      return "Tap this while you are at home. iOS then asks for your location."
    }
    return desk.isTold ? nil : "Your server has not heard this yet. It goes out by itself."
  }

  static func needsSettings(_ desk: HomeDesk) -> Bool {
    switch desk.permission {
    case .refused, .rough: true
    case .whileOpen: desk.isOn
    case .unasked, .always: false
    }
  }
}

import Look
import SwiftUI
import UIKit
import WidgetKit
import XinuProtocol

/// The frame of each widget. Whatever is private in it gives way to one general line while the phone is locked.
public struct WidgetFace<Content: Codable & Sendable & Equatable, Face: View>: View {
  private let shown: Dated<Content>?
  private let now: Date
  private let face: (Content) -> Face
  @Environment(\.redactionReasons) private var redaction

  /// `shown` is nil without a file, and while the phone is locked.
  public init(
    _ shown: Dated<Content>?, now: Date, @ViewBuilder face: @escaping (Content) -> Face
  ) {
    self.shown = shown
    self.now = now
    self.face = face
  }

  public var body: some View {
    Group {
      if let shown, redaction.isEmpty {
        VStack(alignment: .leading, spacing: Space.xs) {
          face(shown.content)
            .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
          if shown.isOld(at: now) {
            Text("As of \(shown.asOf, format: .dateTime.weekday().hour().minute())")
              .font(Letters.caption).foregroundStyle(Tint.text2).lineLimit(1)
          }
        }
        .privacySensitive()
      } else {
        QuietFace("lock", "Open Xinu Bot to see this")
      }
    }
    .foregroundStyle(Tint.ink).multilineTextAlignment(.leading)
    .minimumScaleFactor(Fade.shrink)
    // The square does not grow with the letters, so from here on they would only be cut.
    .dynamicTypeSize(...DynamicTypeSize.accessibility2)
    .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
  }
}

/// A widget that has nothing to show, and says so in one line.
struct QuietFace: View {
  private let symbol: String
  private let words: LocalizedStringKey

  init(_ symbol: String, _ words: LocalizedStringKey) {
    self.symbol = symbol
    self.words = words
  }

  var body: some View {
    VStack(alignment: .leading, spacing: Space.s) {
      Image(systemName: symbol).font(Letters.stripSymbol).foregroundStyle(Tint.text2)
        .accessibilityHidden(true)
      Spacer(minLength: 0)
      Text(words).font(Letters.row).foregroundStyle(Tint.text2)
    }
    .frame(maxWidth: .infinity, alignment: .leading)
  }
}

extension EnvironmentValues {
  /// Where the pictures of the bots lie.
  @Entry var pictureFolder: SharedFolder? = SharedFolder.standard
}

/// The face of a bot in a widget: the owner's picture where the app laid it there, else the drawn one. On a Home Screen
/// with one colour a photo would be a plain disc, and the drawn face still has its shape.
struct ShownFace: View {
  private let bot: ShownBot
  private let state: AvatarState
  private let side: CGFloat
  @Environment(\.widgetRenderingMode) private var mode
  @Environment(\.pictureFolder) private var folder

  init(_ bot: ShownBot, state: AvatarState, side: CGFloat) {
    (self.bot, self.state, self.side) = (bot, state, side)
  }

  var body: some View {
    AvatarFigure(bot.face, state: state, picture: mode == .fullColor ? picture : nil)
      .frame(width: side, height: side)
  }

  private var picture: Image? {
    bot.face.smallest.flatMap { folder?.picture($0) }.flatMap(UIImage.init(data:))
      .map(Image.init(uiImage:))
  }
}

/// The bots that wait for the owner. One alone looks out of the widget; of several each has a line.
public struct NeedsYouFace: View {
  private let needs: NeedsYou
  /// So many have room.
  private static let most = 3

  public init(_ needs: NeedsYou) { self.needs = needs }

  public var body: some View {
    let entries = needs.entries
    if entries.isEmpty {
      if needs.hasOthers {
        QuietFace("hand.raised", "Something needs you in Xinu Bot")
      } else {
        QuietFace("checkmark.circle", "Nothing needs you")
      }
    } else if entries.count == 1, !needs.hasOthers, let one = entries.first {
      VStack(alignment: .leading, spacing: 0) {
        face(one, Size.Avatar.sheet)
        Spacer(minLength: Space.xs)
        name(one.bot).font(Letters.lead)
        Text(words(one.kind)).font(Letters.second).foregroundStyle(Tint.text2).lineLimit(1)
      }
      .accessibilityElement(children: .combine)
    } else {
      VStack(alignment: .leading, spacing: Space.ten) {
        ForEach(entries.prefix(isMore ? Self.most - 1 : Self.most), id: \.bot.slug) { entry in
          HStack(spacing: Space.s) {
            face(entry, Size.Avatar.inbox)
            VStack(alignment: .leading, spacing: 0) {
              name(entry.bot).font(Letters.second.medium)
              Text(words(entry.kind)).font(Letters.caption).foregroundStyle(Tint.text2)
            }
            .lineLimit(1)
          }
          .accessibilityElement(children: .combine)
        }
        if isMore {
          Text("and others").font(Letters.second).foregroundStyle(Tint.text2)
        }
      }
    }
  }

  private var isMore: Bool { needs.hasOthers || needs.entries.count > Self.most }

  /// In the square, prefer the first whole word to part of a name. VoiceOver still says it all.
  private func name(_ bot: ShownBot) -> some View {
    ViewThatFits(in: .horizontal) {
      Text(verbatim: bot.name).fixedSize()
      Text(verbatim: String(bot.name.prefix { !$0.isWhitespace })).fixedSize()
      Text(verbatim: String(bot.name.prefix(1)))
    }
    .lineLimit(1)
    .accessibilityLabel(Text(verbatim: bot.name))
  }

  private func face(_ entry: NeedsYou.Entry, _ side: CGFloat) -> some View {
    ShownFace(entry.bot, state: .waiting, side: side).accessibilityHidden(true)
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

/// The next part of a trip: what it is, where, and when it starts by the clock there.
public struct NextTripFace: View {
  private let trip: NextTrip?
  private let now: Date
  @Environment(\.dynamicTypeSize) private var textSize

  public init(_ ahead: TripAhead, now: Date) {
    trip = ahead.next
    self.now = now
  }

  public var body: some View {
    if let trip, !trip.isOver(at: now) {
      VStack(alignment: .leading, spacing: 0) {
        if !textSize.isAccessibilitySize {
          Tile(symbol(trip.kind))
        }
        Spacer(minLength: Space.xs)
        Text(verbatim: trip.place).font(Letters.lead).lineLimit(3).exactly()
        Text(verbatim: trip.when).font(Letters.second).foregroundStyle(Tint.text2).lineLimit(2)
          .layoutPriority(1)
      }
      .accessibilityElement(children: .combine)
    } else {
      QuietFace("suitcase", "No trip ahead")
    }
  }

  private func symbol(_ kind: String) -> String {
    switch kind {
    case "flight": "airplane"
    case "hotel": "bed.double"
    case "car": "car"
    default: "suitcase"
    }
  }
}

/// A view that the owner kept: its name and the face of its bot, and nothing of what stands in it.
public struct KeptViewFace: View {
  private let view: ShownViews.Entry?
  private let isWide: Bool
  @Environment(\.dynamicTypeSize) private var textSize

  public init(_ views: ShownViews, isWide: Bool) {
    view = views.views.first
    self.isWide = isWide
  }

  public var body: some View {
    if let view {
      if isWide {
        HStack(spacing: Space.l) {
          Text(verbatim: view.title).font(Letters.heading).lineLimit(3)
            .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .bottomLeading)
          face(view, Size.Avatar.pin)
        }
      } else {
        VStack(alignment: .leading, spacing: 0) {
          face(view, Size.Avatar.list)
          Spacer(minLength: Space.xs)
          Text(verbatim: view.title).font(Letters.lead).lineLimit(3)
        }
      }
    } else if !isWide && textSize.isAccessibilitySize {
      QuietFace("square.dashed", "Tap “Show in Widgets”")
    } else {
      QuietFace("square.dashed", "Choose “Show in Widgets” in the menu of a view you kept")
    }
  }

  private func face(_ view: ShownViews.Entry, _ side: CGFloat) -> some View {
    ShownFace(view.bot, state: .idle, side: side)
      .accessibilityLabel(Text(verbatim: view.bot.name))
  }
}

/// What the gallery of the system shows before a widget is placed: nothing of the owner's.
extension NeedsYou {
  public static let example = NeedsYou(entries: [
    Entry(bot: .poppy, kind: .approval), Entry(bot: .atlas, kind: .question),
  ])
}
extension TripAhead {
  public static func example(at now: Date) -> TripAhead {
    let start = now.addingTimeInterval(26 * 60 * 60)
    return TripAhead(
      next: NextTrip(kind: "flight", start: start, zone: nil, hasTime: true, place: "Lisbon"))
  }
}
extension ShownViews {
  public static let example = ShownViews(views: [
    Entry(id: "example", title: "Dinners this week", bot: .poppy, thread: "", card: "")
  ])
}
extension ShownHouse {
  public static let example = ShownHouse(
    parts: [
      Part(
        id: "1", name: "Lamp", symbol: "lightbulb", line: "On", state: .on, isOn: true,
        act: .switches),
      Part(id: "2", name: "Fan", symbol: "fan", line: "Off", act: .switches),
    ], scenes: [])
}
extension ShownBot {
  static let poppy = ShownBot(
    slug: "poppy", name: "Poppy", look: BotLook(shape: "egg", colour: "tomato"))
  static let atlas = ShownBot(slug: "atlas", name: "Atlas", look: nil)
}

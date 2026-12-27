import Look
import SwiftUI
import WidgetKit
import XinuShared

/// What one widget has to show at one moment. Without a file, and while the phone is locked, `content` is nil.
struct Shown<Content: Codable & Sendable & Equatable>: TimelineEntry {
  let date: Date
  let content: Dated<Content>?
}

/// Reads the file of a widget. The app asks for this whenever it has written another one.
struct FileProvider<Content: Codable & Sendable & Equatable>: TimelineProvider {
  let surface: Surface

  func placeholder(in context: Context) -> Shown<Content> { Shown(date: .now, content: nil) }

  private var now: Shown<Content> {
    Shown(date: .now, content: SharedFolder.standard?.read(Content.self, of: surface))
  }

  func getSnapshot(in context: Context, completion: @escaping (Shown<Content>) -> Void) {
    completion(now)
  }

  func getTimeline(in context: Context, completion: @escaping (Timeline<Shown<Content>>) -> Void) {
    completion(Self.timeline(now))
  }

  /// It is drawn once more when it gets old, so that it says so without the app.
  static func timeline(_ now: Shown<Content>) -> Timeline<Shown<Content>> {
    var entries = [now]
    if let content = now.content, !content.isOld(at: now.date) {
      let old = content.asOf.addingTimeInterval(Dated<Content>.fresh + 1)
      entries.append(Shown(date: old, content: content))
    }
    return Timeline(entries: entries, policy: .never)
  }
}

/// The face of a bot in a widget: the owner's picture where the app laid it there, else the drawn one. On a Home Screen
/// with one colour a photo would be a plain disc, and the drawn face still has its shape.
struct ShownFace: View {
  let bot: ShownBot
  let state: AvatarState
  @Environment(\.widgetRenderingMode) private var mode

  var body: some View {
    AvatarFigure(bot.face, state: state, picture: mode == .fullColor ? picture : nil)
      .frame(width: Size.Avatar.header, height: Size.Avatar.header)
  }

  private var picture: Image? {
    bot.face.smallest.flatMap { SharedFolder.standard?.picture($0) }.flatMap(UIImage.init(data:))
      .map(Image.init(uiImage:))
  }
}

/// The frame of each widget. Whatever is private in it gives way to one general line while the phone is locked.
struct WidgetPage<Content: Codable & Sendable & Equatable, Page: View>: View {
  let shown: Shown<Content>
  @ViewBuilder let page: (Content) -> Page
  @Environment(\.redactionReasons) private var redaction

  var body: some View {
    Group {
      if let dated = shown.content, redaction.isEmpty {
        VStack(alignment: .leading, spacing: Space.xs) {
          page(dated.content).frame(maxHeight: .infinity, alignment: .topLeading)
          if dated.isOld(at: shown.date) {
            Text("As of \(dated.asOf, format: .dateTime.weekday().hour().minute())")
              .font(Letters.caption).foregroundStyle(Tint.text2)
          }
        }
        .privacySensitive()
      } else {
        Text("Open Xinu Bot to see this").font(Letters.second).foregroundStyle(Tint.text2)
      }
    }
    .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
    .containerBackground(Tint.canvas, for: .widget)
  }
}

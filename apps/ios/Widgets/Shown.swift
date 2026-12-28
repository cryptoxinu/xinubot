import Foundation
import WidgetKit
import XinuShared

/// What one widget has to show at one moment. Without a file, and while the phone is locked, `content` is nil.
struct Shown<Content: Codable & Sendable & Equatable>: TimelineEntry {
  let date: Date
  let content: Dated<Content>?
}

/// Reads the file of a widget. The app asks for this whenever it has written another one.
struct FileProvider<Content: Codable & Sendable & Equatable>: TimelineProvider {
  let surface: WidgetSurface
  /// For the gallery, before the widget is placed. Then there is no file yet.
  let example: Content

  func placeholder(in context: Context) -> Shown<Content> { Shown(date: .now, content: nil) }

  private var now: Shown<Content> {
    Shown(date: .now, content: SharedFolder.standard?.read(Content.self, of: surface))
  }

  func getSnapshot(in context: Context, completion: @escaping (Shown<Content>) -> Void) {
    completion(context.isPreview ? .example(example) : now)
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

extension Shown {
  static func example(_ content: Content) -> Self {
    Self(date: .now, content: Dated(content, asOf: .now))
  }
}

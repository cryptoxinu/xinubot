import AppIntents
import Look
import SwiftUI
import WidgetKit
import XinuShared

/// A view that the owner kept, by its title and its bot. A tap opens it in the app.
struct KeptViewSmall: Widget {
  var body: some WidgetConfiguration {
    AppIntentConfiguration(
      kind: "view.small", intent: KeptViewChoice.self, provider: KeptViewProvider()
    ) { KeptViewPage(shown: $0, isWide: false) }
    .configurationDisplayName("Kept View")
    .description("Opens a view that you gave to the widgets.")
    .supportedFamilies([.systemSmall])
  }
}

struct KeptViewMedium: Widget {
  var body: some WidgetConfiguration {
    AppIntentConfiguration(
      kind: "view.medium", intent: KeptViewChoice.self, provider: KeptViewProvider()
    ) { KeptViewPage(shown: $0, isWide: true) }
    .configurationDisplayName("Kept View")
    .description("Opens a view that you gave to the widgets.")
    .supportedFamilies([.systemMedium])
  }
}

struct KeptViewChoice: WidgetConfigurationIntent {
  static let title: LocalizedStringResource = "Kept View"

  @Parameter(title: "View", description: "Without one it is the view that changed last.")
  var view: KeptViewEntity?

  init() {}
}

struct KeptViewEntity: AppEntity {
  static let typeDisplayRepresentation: TypeDisplayRepresentation = "Kept View"
  static let defaultQuery = KeptViewQuery()

  let id: String
  let title: String
  var displayRepresentation: DisplayRepresentation { DisplayRepresentation(title: "\(title)") }
}

struct KeptViewQuery: EntityQuery {
  private var all: [KeptViewEntity] {
    let shown = SharedFolder.standard?.read(ShownViews.self, of: .keptViews)
    return shown?.content.views.map { KeptViewEntity(id: $0.id, title: $0.title) } ?? []
  }

  /// One that is gone keeps its place in the widget, so that no other view takes it.
  func entities(for identifiers: [String]) async throws -> [KeptViewEntity] {
    identifiers.map { id in
      all.first { $0.id == id } ?? KeptViewEntity(id: id, title: "Not in the widgets any more")
    }
  }
  func suggestedEntities() async throws -> [KeptViewEntity] { all }
}

struct KeptViewProvider: AppIntentTimelineProvider {
  typealias Entry = Shown<ShownViews>

  func placeholder(in context: Context) -> Entry { Entry(date: .now, content: nil) }
  func snapshot(for choice: KeptViewChoice, in context: Context) async -> Entry {
    context.isPreview ? .example(ShownViews.example) : read(choice)
  }
  func timeline(for choice: KeptViewChoice, in context: Context) async -> Timeline<Entry> {
    FileProvider<ShownViews>.timeline(read(choice))
  }

  /// Only the one that is shown stays in it. One that is no longer kept leaves the widget empty, not with another.
  private func read(_ choice: KeptViewChoice) -> Entry {
    guard let shown = SharedFolder.standard?.read(ShownViews.self, of: .keptViews) else {
      return Entry(date: .now, content: nil)
    }
    let all = shown.content.views
    let one = choice.view.map { picked in all.first { $0.id == picked.id } } ?? all.first
    let views = ShownViews(views: one.map { [$0] } ?? [])
    return Entry(date: .now, content: Dated(views, asOf: shown.asOf))
  }
}

private struct KeptViewPage: View {
  let shown: Shown<ShownViews>
  let isWide: Bool

  var body: some View {
    WidgetFace(shown.content, now: shown.date) { KeptViewFace($0, isWide: isWide) }
      .containerBackground(Tint.canvas, for: .widget)
      .widgetURL(link)
  }

  private var link: URL? {
    guard let view = shown.content?.content.views.first, !view.card.isEmpty else { return nil }
    return URL(string: "xinubot://thread/\(view.thread)/card/\(view.card)")
  }
}

import Look
import SwiftUI
import XinuCards
import XinuKit
import XinuProtocol

/// Every tracker with a row in it, or those that one bot keeps.
enum TrackersSurface: Surface {
  static let id = "trackers"
  static let opensAsPage = true

  static func route(_ bot: Slug? = nil) -> SurfaceRoute {
    SurfaceRoute(surface: id, parameters: bot.map { ["bot": $0] } ?? [:])
  }

  @ViewBuilder static func screen(_ parameters: [String: String], _ context: SurfaceContext)
    -> some View
  {
    if let model = TrackersModel.on(context.stage) {
      TrackersPage(model: model, stage: context.stage, bot: parameters["bot"])
    }
  }
}

/// One tracker as a table. A card names its space. For an older one the page finds that by one of its rows.
enum TrackerSurface: Surface {
  static let id = "tracker"
  static let opensAsPage = true

  static func open(_ slug: Slug, space: Slug? = nil, record: RecordId? = nil) -> ActionEffect {
    // The rows of a trip read as a journey and not as a table.
    slug == TripsSurface.tracker
      ? TripsSurface.open(space: space, record: record)
      : .open(surface: id, parameters(slug, space, record))
  }

  static func parameters(_ slug: Slug, _ space: Slug?, _ record: RecordId?) -> [String: String] {
    var all = ["slug": slug]
    all["space"] = space
    all["record"] = record
    return all
  }

  static func screen(_ parameters: [String: String], _ context: SurfaceContext) -> some View {
    TrackerFinder(
      slug: parameters["slug"] ?? "", asked: parameters["space"], record: parameters["record"],
      stage: context.stage
    ) { TrackerPageView(model: $0, stage: context.stage) }
  }
}

/// One row of a tracker, with every field that it has.
enum TrackerRowSurface: Surface {
  static let id = "tracker_row"
  static let opensAsPage = true

  @MainActor static func open(_ record: RecordId, in model: TrackerModel) -> ActionEffect {
    .open(surface: id, TrackerSurface.parameters(model.slug, model.space, record))
  }

  @ViewBuilder static func screen(_ parameters: [String: String], _ context: SurfaceContext)
    -> some View
  {
    if let space = parameters["space"], let slug = parameters["slug"],
      let record = parameters["record"],
      let model = TrackerModel.on(context.stage, space: space, slug: slug)
    {
      TrackerRowPage(model: model, record: record, stage: context.stage)
    }
  }
}

/// Finds the tracker that is meant. Where only its name is known the owner says in which space it is, also with a single one
/// of that name: the one that is meant can be another that is gone.
struct TrackerFinder<Content: View>: View {
  let slug: Slug
  let asked: Slug?
  let record: RecordId?
  let stage: Stage
  @ViewBuilder let content: (TrackerModel) -> Content
  @State private var found: Slug?
  @State private var hasLooked = false

  var body: some View {
    let trackers = TrackersModel.on(stage)
    if let space = asked ?? found, let model = TrackerModel.on(stage, space: space, slug: slug) {
      content(model)
    } else {
      SidePage("\(Words.space(slug))", id: "tracker.find", isList: true) {
        if let trackers { looking(trackers) } else { TrackerAway() }
      }
      .task(id: trackers.map { TrackerAsk($0.host) }) {
        hasLooked = false
        found = await trackers?.space(of: slug, record: record)
        if !Task.isCancelled { hasLooked = true }
      }
    }
  }

  @ViewBuilder private func looking(_ trackers: TrackersModel) -> some View {
    let spaces = trackers.spaces(of: slug)
    if !hasLooked {
      ComingRows("Looking for it")
    } else if !spaces.isEmpty {
      VStack(alignment: .leading, spacing: 0) {
        Text("In which space?").titleLetters().foregroundStyle(Tint.ink)
          .accessibilityAddTraits(.isHeader)
          .padding(.horizontal, Space.page).padding(.vertical, Space.l)
        ForEach(spaces, id: \.self) { space in
          Button {
            found = space
          } label: {
            ListRow(Text(verbatim: Words.space(space))) { Tile("tablecells") }
          }
          .buttonStyle(RowStyle()).accessibilityIdentifier("tracker.space.\(space)")
        }
      }
    } else if !trackers.host.link.isLive {
      TrackerAway()
    } else if let problem = trackers.problem {
      TrackerProblem(words: problem) {
        Task { found = await trackers.space(of: slug, record: record) }
      }
    } else {
      Hero(.app, title: Text("Nothing here yet"), line: Text("Rows show up as your bots add them."))
        .padding(.top, Space.xl).accessibilityIdentifier("tracker.empty")
    }
  }
}

/// Nothing was read of it while the Mac answered, so there is nothing to show.
struct TrackerAway: View {
  var body: some View {
    Hero(
      .app, state: .asleep, title: Text("Your Mac cannot be reached"),
      line: Text("This opens when it’s back.")
    )
    .padding(.top, Space.xl).accessibilityIdentifier("tracker.offline")
  }
}

struct TrackerProblem: View {
  let words: String
  let again: () -> Void

  var body: some View {
    VStack(alignment: .leading, spacing: Space.m) {
      Text(verbatim: words).font(Letters.message).foregroundStyle(Tint.ink)
        .fixedSize(horizontal: false, vertical: true)
      QuietAction(.tryNow, words: "Try again", id: "tracker.retry", action: again)
    }
    .frame(maxWidth: .infinity, alignment: .leading)
    .padding(.horizontal, Space.page).accessibilityIdentifier("tracker.problem")
  }
}

/// How old the rows are, where they are not of now.
struct TrackerStanding: View {
  let model: TrackerModel

  var body: some View {
    if let copy = model.copy {
      let read = Words.at(copy.readAt, now: .now)
      if !model.host.link.isLive {
        NoteLine(
          symbol: "wifi.slash",
          text: Text("Your Mac cannot be reached. This is how it was \(read).")
        )
        .accessibilityIdentifier("tracker.standing")
      } else if let problem = model.problem {
        NoteLine(
          symbol: "exclamationmark.triangle",
          text: Text("\(problem) This is how it was \(read).")
        )
        .accessibilityIdentifier("tracker.standing")
      }
    }
  }
}

/// What makes a page read anew at once. Changes that went by without a word count as news of the model.
struct TrackerAsk: Equatable {
  let isLive: Bool
  let purges: Int
  let isUnsure: Bool

  @MainActor init(_ host: any TrackerHost) {
    (isLive, purges, isUnsure) = (host.link.isLive, host.purges, host.isUnsure)
  }
}

/// Reads a tracker when its page opens, when the Mac is back and after something was deleted for good, and once more
/// when a sheet over it closes: a change may have been undone there. A change that somebody makes elsewhere is read too.
/// What the owner is asked and what they have typed is no part of the model that is read, so it stays.
struct ReadsTracker: ViewModifier {
  let model: TrackerModel
  let stage: Stage
  @Environment(\.trackerIsPicture) private var isPicture

  func body(content: Content) -> some View {
    content
      .task(id: TrackerAsk(model.host)) {
        // Another page of the same tracker may wait for this reading, so it goes on when this page is left.
        if !isPicture { await Task { await model.load() }.value }
      }
      // Not a part of the task above, which would begin anew with each of many changes.
      .onChange(of: model.news) { if !isPicture { Task { await model.follow() } } }
      .onChange(of: stage.surface) { before, now in
        if before != nil, now == nil { Task { await model.load() } }
      }
      .refreshable { await model.load() }
  }
}

/// The same for the list of all of them.
struct ReadsTrackers: ViewModifier {
  let model: TrackersModel
  @Environment(\.trackerIsPicture) private var isPicture

  func body(content: Content) -> some View {
    content
      .task(id: TrackerAsk(model.host)) {
        if !isPicture { await model.load() }
      }
      .onChange(of: model.news) { if !isPicture { Task { await model.follow() } } }
  }
}

/// What waits for the owner's yes in a row, for as long as its page is open.
struct ReadsProposals: ViewModifier {
  let model: TrackerModel
  @Environment(\.trackerIsPicture) private var isPicture

  private struct Ask: Equatable {
    let base: TrackerAsk
    let news: Int
  }

  func body(content: Content) -> some View {
    content.task(id: Ask(base: TrackerAsk(model.host), news: model.host.proposalNews)) {
      if !isPicture { await model.readProposals() }
    }
  }
}

extension EnvironmentValues {
  /// A picture shows what its test put there, and reads nothing.
  @Entry var trackerIsPicture = false
}

/// Rows drawn by the kit, each of which opens.
struct KitRows: View {
  private let sent: KitView
  private let open: @MainActor @Sendable (RecordId) -> Void
  @State private var model: KitModel

  init(_ view: KitView, open: @escaping @MainActor @Sendable (RecordId) -> Void) {
    sent = view
    self.open = open
    _model = State(initialValue: KitModel(view, ofEngine: true))
  }

  var body: some View {
    KitPage(model, bot: .app, act: act).onChange(of: sent) { model.take($1) }
  }

  private func act(_ outgoing: KitOutgoing) {
    if case .step(let act) = outgoing, let row = act.row { open(row) }
  }
}

struct TrackersPage: View {
  let model: TrackersModel
  let stage: Stage
  var bot: Slug?
  @Environment(\.botFaces) private var faces

  private var face: BotFace? { faces.first { $0.slug == bot } }

  var body: some View {
    SidePage("Trackers", id: TrackersSurface.id, isList: true) {
      if let all = model.all(of: bot), !all.isEmpty {
        LazyVStack(alignment: .leading, spacing: 0) {
          if !model.host.link.isLive {
            NoteLine(symbol: "wifi.slash", text: Text("Your Mac cannot be reached."))
              .padding(.horizontal, Space.page).padding(.vertical, Space.s)
          }
          ForEach(all, id: \.name) { tracker in
            Button {
              Task {
                let route = TrackerPlaces.route(tracker)
                await stage.perform(.open(surface: route.surface, route.parameters), card: nil)
              }
            } label: {
              ListRow(
                Text(verbatim: Words.space(tracker.slug)),
                line: Text(verbatim: TrackerPlaces.line(tracker))
              ) { Tile(TrackerPlaces.symbol(tracker)) }
              .multilineTextAlignment(.leading)
            }
            .buttonStyle(RowStyle()).accessibilityElement(children: .combine)
            .accessibilityIdentifier("tracker.\(tracker.name)")
          }
        }
      } else if !model.host.link.isLive {
        TrackerAway()
      } else if let problem = model.problem {
        TrackerProblem(words: problem) { Task { await model.load() } }
      } else if model.all == nil {
        ComingRows("Looking for your trackers")
      } else {
        Hero(
          face ?? .app, title: Text("Nothing here yet"),
          line: face.map { Text("What \($0.name) keeps track of for you shows up here.") }
            ?? Text("What your bots keep track of for you shows up here.")
        )
        .padding(.top, Space.xl).accessibilityIdentifier("trackers.empty")
      }
    }
    .modifier(ReadsTrackers(model: model))
    .refreshable { await model.load() }
  }
}

extension TrackerListed {
  /// No two trackers of one space have the same slug.
  var name: String { "\(space)/\(slug)" }
}

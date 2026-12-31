import Look
import SwiftUI
import XinuCards
import XinuCompat
import XinuProtocol
import XinuSync

/// What the bots do by themselves. It is a page, so that the sheet that the owner signs can lie over it.
enum RoutinesSurface: Surface {
  static let id = "routines"
  static let opensAsPage = true

  /// Without a bot: those of all of them.
  static func route(_ bot: Slug? = nil) -> SurfaceRoute {
    SurfaceRoute(surface: id, parameters: bot.map { ["bot": $0] } ?? [:])
  }

  static func screen(_ parameters: [String: String], _ context: SurfaceContext) -> some View {
    RoutinesPage(RoutinesModel(bot: parameters["bot"], stage: context.stage))
  }
}

struct RoutinesPage: View {
  @State private var model: RoutinesModel
  @Environment(\.botFaces) private var faces

  init(_ model: RoutinesModel) { _model = State(initialValue: model) }

  private var stage: Stage { model.stage }
  private var face: BotFace { faces.first { $0.slug == model.bot } ?? .app }

  var body: some View {
    SidePage("\(RoutineWords.title)", id: "routines", isList: true) {
      if model.isLoaded {
        OutOfReach(host: stage.host, age: model.age, problem: model.problem, now: model.now)
        if model.routines.isEmpty { empty } else { list }
      } else if let problem = model.problem {
        Hero(
          face, state: .asleep, title: Text("Routines unavailable"), line: Text(address: problem)
        )
        .padding(.top, Space.xxl)
        Pill("Try again", size: .large, id: "routines.retry") { Task { await model.load() } }
          .padding(.top, Space.xl)
      } else {
        ComingRows("Loading routines")
      }
    } buttons: {
      if !model.picked.isEmpty {
        Pill(size: .large, id: "routines.approve") {
          Task { await model.approve(model.picked) }
        } words: {
          Text(verbatim: RoutineWords.approve(model.picked.count))
        }
        .disabled(!model.canAct)
      }
    }
    .refreshable { await model.load() }
    .followsRoutines(stage) { await model.load() }
  }

  private var empty: some View {
    VStack(spacing: Space.xl) {
      Hero(
        face, title: Text("Nothing starts by itself yet"),
        line: Text("Tell a bot what to do every morning, or begin with an idea."))
      Pill("See ideas", size: .large, id: "routines.ideas") {
        open(IdeasSurface.route(model.bot))
      }
      board
    }
    .padding(.top, Space.xxl)
  }

  private var list: some View {
    LazyVStack(alignment: .leading, spacing: Space.m) {
      let asking = model.asking
      if !asking.isEmpty {
        VStack(alignment: .leading, spacing: 0) {
          GroupLabel("\(RoutineWords.asking(asking.count))")
          ForEach(asking, id: \.place) { tick($0) }
        }
      }
      ForEach(model.routines, id: \.place) { view in
        RoutineCard(view: view, model: model, bot: name(view)) {
          open(RoutineSurface.route(view.bot, view.slug))
        }
      }
      board
    }
    .padding(.bottom, Space.xxl)
  }

  /// On the page of one bot its name says nothing new.
  private func name(_ view: AutomationView) -> String? {
    guard model.bot == nil else { return nil }
    return faces.first { $0.slug == view.bot }?.name ?? Words.space(view.bot)
  }

  private var board: some View {
    Button {
      open(TaskBoardSurface.route(model.bot))
    } label: {
      ListRow(Text(verbatim: TaskBoardWords.title), line: Text(verbatim: TaskBoardWords.card)) {
        Tile("checklist")
      }
      .multilineTextAlignment(.leading)
    }
    .buttonStyle(RowStyle()).accessibilityIdentifier("routines.board")
  }

  private func tick(_ view: AutomationView) -> some View {
    let isPicked = model.isPicked(view)
    return Button {
      model.pick(view, !isPicked)
    } label: {
      ListRow(
        Text(MarkedText.attributed(view.name)),
        line: Text(verbatim: RoutineWords.when(view.sheet?.when ?? view.when)), isBeside: true
      ) {
        Tile("repeat")
      } end: {
        Image(systemName: isPicked ? "checkmark.circle.fill" : "circle")
          .font(Letters.tileSymbol).accessibilityHidden(true)
      }
      .multilineTextAlignment(.leading)
    }
    .buttonStyle(RowStyle())
    .accessibilityElement(children: .combine)
    .accessibilityAddTraits(isPicked ? [.isButton, .isSelected] : .isButton)
    .accessibilityHint(isPicked ? "Leaves it out" : "Approves it with the others")
    .accessibilityIdentifier("routines.pick.\(view.slug)")
  }

  private func open(_ route: SurfaceRoute) {
    Task { await stage.perform(.open(surface: route.surface, route.parameters), card: nil) }
  }
}

/// One routine: its name with "On" or "Off", when it starts, how it went, and each reason why it stands still.
struct RoutineCard: View {
  let view: AutomationView
  let model: RoutinesModel
  let bot: String?
  let open: () -> Void

  var body: some View {
    VStack(alignment: .leading, spacing: Space.s) {
      Abreast(alignment: .center, spacing: Space.s) {
        Button(action: open) {
          Text(MarkedText.attributed(view.name)).font(Letters.message.semibold)
            .multilineTextAlignment(.leading)
            .frame(maxWidth: .infinity, minHeight: Size.touch, alignment: .leading)
            .contentShape(.rect)
        }
        .buttonStyle(RowStyle()).accessibilityHint("Opens it")
        .accessibilityIdentifier("routines.open.\(view.slug)")
        RoutineSwitch(view: view, model: model)
      }
      Text(verbatim: when).font(Letters.second)
      RoutineFacts(view: view, now: model.now)
      RoutineHolds(view: view, model: model)
      RoutineSaid(view: view, model: model)
    }
    .foregroundStyle(Tint.ink)
    .frame(maxWidth: .infinity, alignment: .leading)
    .padding(.horizontal, Space.l).padding(.vertical, Space.m)
    .ground(.card).padding(.horizontal, Space.page)
    .accessibilityElement(children: .contain)
  }

  private var when: String {
    let when = RoutineWords.when(view.when)
    return bot.map { "\($0) · \(when)" } ?? when
  }
}

/// "On" and "Off" can be changed here. "Held" is only a word, since something else has to end first.
struct RoutineSwitch: View {
  let view: AutomationView
  let model: RoutinesModel

  var body: some View {
    let word = RoutineWords.state(view.state)
    Group {
      switch view.state {
      case .on:
        InlinePill(word, id: "routines.switch.\(view.slug)") {
          Button("Pause it") { Task { await model.pause(view) } }
          Button("Turn it off") { Task { await model.turnOff(view) } }
        }
      case .off where view.sheet != nil:
        InlinePill(word, id: "routines.switch.\(view.slug)") {
          Button("Turn it on") { Task { await model.approve([view]) } }
        }
      case .off, .held, .needsApproval:
        Text(verbatim: word).font(Letters.second).foregroundStyle(Tint.text2)
          .accessibilityIdentifier("routines.state.\(view.slug)")
      }
    }
    .disabled(!model.canAct || model.busy != nil)
  }
}

/// When it starts next, how it went last, what it costs and how urgent it is.
struct RoutineFacts: View {
  let view: AutomationView
  let now: Date
  var isEditing = false

  var body: some View {
    VStack(alignment: .leading, spacing: Space.hair) {
      if let next = RoutineWords.next(view, now: now) {
        Text(verbatim: next).foregroundStyle(Tint.ink)
      }
      if let last = view.last {
        Text(verbatim: RoutineWords.last(last, now: now))
        ForEach(last.did ?? [], id: \.self) { Text(MarkedText.attributed($0)) }
        ForEach(last.standIns ?? [], id: \.self) { Text(MarkedText.attributed($0)) }
      }
      if let waitsFor = view.waitsFor {
        Text(MarkedText.attributed("It waits for \(waitsFor).")).foregroundStyle(Tint.ink)
      }
      if let waits = view.waits { Text(MarkedText.attributed(waits)).foregroundStyle(Tint.ink) }
      Text(verbatim: RoutineWords.cost(view, isEditing: isEditing))
      if view.hasChangeWaiting {
        Text(verbatim: RoutineWords.changeWaits).foregroundStyle(Tint.ink)
      }
    }
    .font(Letters.small).foregroundStyle(Tint.text2)
    .fixedSize(horizontal: false, vertical: true)
  }
}

/// What it does to others each time, as the owner ordered it, and the way to take that back.
struct RoutineActs: View {
  let view: AutomationView
  let model: RoutinesModel

  var body: some View {
    if let acts = view.acts, !acts.isEmpty {
      VStack(alignment: .leading, spacing: Space.xs) {
        ForEach(RoutineWords.acts(acts), id: \.self) { line in
          Text(verbatim: line).font(Letters.second)
            .fixedSize(horizontal: false, vertical: true)
        }
        if acts.contains(where: { !$0.asks }) {
          WordButton("\(RoutineWords.askFirst)", .ink, id: "routine.ask") {
            Task { await model.askFirst(view) }
          }
          .disabled(!model.canAct || model.busy != nil)
        }
      }
      .accessibilityElement(children: .contain).accessibilityIdentifier("routine.acts")
    }
  }
}

/// Each reason why it stands still, and what ends it. One signature ends all that need one.
struct RoutineHolds: View {
  let view: AutomationView
  let model: RoutinesModel

  var body: some View {
    let reasons = view.reasons
    if !reasons.isEmpty {
      VStack(alignment: .leading, spacing: Space.xs) {
        ForEach(reasons, id: \.cause) { hold in
          Text(verbatim: hold.words).font(Letters.second)
            .fixedSize(horizontal: false, vertical: true)
            .accessibilityIdentifier("routines.held.\(hold.cause)")
          switch hold.end {
          case .connection:
            act("Open the connection", hold)
          case .result:
            if view.threadId != nil { act("Open its results", hold) }
          case .approval, .unknown: EmptyView()
          }
        }
        if let first = reasons.first(where: { $0.end == .approval }), view.sheet != nil {
          act("\(RoutineWords.startAgain)", first).disabled(!model.canAct)
        }
      }
    }
  }

  private func act(_ words: LocalizedStringKey, _ hold: RoutineHold) -> some View {
    WordButton(words, .ink, id: "routines.end.\(hold.cause)") {
      Task { await model.end(hold, of: view) }
    }
    .frame(minHeight: Size.target)
  }
}

/// What became of the last act on this routine.
struct RoutineSaid: View {
  let view: AutomationView
  let model: RoutinesModel

  var body: some View {
    if let refused = model.refused[view.place] {
      Text(address: refused).font(Letters.second).foregroundStyle(Tint.danger)
        .fixedSize(horizontal: false, vertical: true).accessibilityIdentifier("routines.refused")
    } else if let said = model.said[view.place] {
      Text(verbatim: said).font(Letters.second).accessibilityIdentifier("routines.said")
    }
  }
}

private struct RoutineNews: Equatable {
  let news: Int
  let line: LineNews
}

/// What the line to the Mac makes a page read again for, whatever it shows.
struct LineNews: Equatable {
  let isLive: Bool
  /// Words that were removed must not stay on a page either.
  let purges: Int
  let isUnsure: Bool
  /// A snapshot can come while the line stays live, and tells of nothing that changed.
  let jumps: Int

  @MainActor init(_ host: any StageHost) {
    (isLive, purges) = (host.link.isLive, host.purges)
    (isUnsure, jumps) = (host.isUnsure, host.jumps)
  }
}

extension View {
  /// Reads again when the Mac is back, when it says that a routine changed, and when the owner's sheet has closed.
  func followsRoutines(_ stage: Stage, _ load: @escaping @MainActor () async -> Void) -> some View {
    let heard = (stage.host as? Workspace)?.news
    let news = RoutineNews(news: heard?.automations ?? 0, line: LineNews(stage.host))
    return task(id: news) { await load() }
      .onChange(of: stage.signing == nil) { _, isOver in
        if isOver { Task { await load() } }
      }
  }
}

import Look
import SwiftUI
import XinuCards
import XinuCompat
import XinuProtocol
import XinuSync

/// What the bots have built: small programs that work by themselves, each with its pages.
enum SystemsSurface: Surface {
  static let id = "systems"
  static let opensAsPage = true

  /// Without a bot: those of all of them.
  static func route(_ bot: Slug? = nil) -> SurfaceRoute {
    SurfaceRoute(surface: id, parameters: bot.map { ["bot": $0] } ?? [:])
  }

  static func screen(_ parameters: [String: String], _ context: SurfaceContext) -> some View {
    SystemsPage(SystemsModel(bot: parameters["bot"], stage: context.stage))
  }
}

struct SystemsPage: View {
  @State private var model: SystemsModel
  @Environment(\.botFaces) private var faces

  init(_ model: SystemsModel) { _model = State(initialValue: model) }

  private var stage: Stage { model.stage }
  private var face: BotFace { faces.first { $0.slug == model.bot } ?? .app }

  var body: some View {
    SidePage("\(SystemWords.title)", id: "systems", isList: true) {
      if model.isLoaded {
        OutOfReach(host: stage.host, age: model.age, problem: model.problem, now: model.now)
        if model.systems.isEmpty, model.removed.isEmpty { empty } else { list }
      } else if let problem = model.problem {
        Hero(face, state: .asleep, title: Text("Systems unavailable"), line: Text(address: problem))
          .padding(.top, Space.xxl)
        Pill("Try again", size: .large, id: "systems.retry") { Task { await model.load() } }
          .padding(.top, Space.xl)
      } else {
        ComingRows("Loading systems")
      }
    }
    .refreshable { await model.load() }
    .followsSystems(stage) { await model.load() }
  }

  private var empty: some View {
    VStack(spacing: Space.xl) {
      Hero(
        face, title: Text("Nothing is built yet"),
        line: Text("Say what you want pulled, watched or kept up, and a bot builds it for you."))
      Pill("See ideas", size: .large, id: "systems.ideas") { open(IdeasSurface.route(model.bot)) }
    }
    .padding(.top, Space.xxl)
  }

  private var list: some View {
    LazyVStack(alignment: .leading, spacing: Space.m) {
      ForEach(model.systems, id: \.place) { system in
        SystemCard(system: system, model: model, bot: face(system)) {
          open(SystemSurface.route(system))
        }
      }
      if !model.removed.isEmpty {
        VStack(alignment: .leading, spacing: 0) {
          GroupLabel("Removed")
          ForEach(model.removed, id: \.place) { system in
            ListRow(Text(verbatim: MarkedText.legible(system.name)), line: Text("Kept for 30 days"))
            {
              EmptyView()
            } end: {
              QuietAction(.bringBack, id: "systems.restore.\(system.slug)") {
                Task { await model.set(system, .restore) }
              }
              .disabled(!model.canAct || model.busy != nil)
            }
            SystemRefused(system: system, model: model).padding(.horizontal, Space.page)
          }
        }
      }
    }
    .padding(.bottom, Space.xxl)
  }

  private func face(_ system: SystemView) -> BotFace {
    faces.first { $0.slug == system.bot }
      ?? BotFace(slug: system.bot, name: Words.space(system.bot))
  }

  private func open(_ route: SurfaceRoute) {
    Task { await stage.perform(.open(surface: route.surface, route.parameters), card: nil) }
  }
}

/// One system: its name with how it stands, one line about it, and its pages, each one tap away.
struct SystemCard: View {
  let system: SystemView
  let model: SystemsModel
  let bot: BotFace
  let open: () -> Void

  var body: some View {
    VStack(alignment: .leading, spacing: Space.s) {
      Abreast(alignment: .center, spacing: Space.s) {
        Button(action: open) {
          HStack(spacing: Space.s) {
            Avatar(bot, size: Size.Avatar.header).accessibilityHidden(true)
            Text(verbatim: MarkedText.legible(system.name)).font(Letters.message.semibold)
              .multilineTextAlignment(.leading)
          }
          .frame(maxWidth: .infinity, minHeight: Size.touch, alignment: .leading)
          .contentShape(.rect)
        }
        .buttonStyle(RowStyle()).accessibilityHint("Opens it")
        .accessibilityIdentifier("systems.open.\(system.slug)")
        SystemSwitch(system: system, model: model)
      }
      Text(verbatim: SystemWords.line(system, now: model.now)).font(Letters.second)
        .foregroundStyle(system.healthWords == nil ? Tint.text2 : Tint.ink)
        .fixedSize(horizontal: false, vertical: true)
      if let pages = system.pages, !pages.isEmpty {
        ScrollView(.horizontal) {
          HStack(spacing: Space.s) {
            ForEach(pages, id: \.name) { SystemPagePill(page: $0, system: system, model: model) }
          }
        }
        .scrollIndicators(.hidden).scrollBounceBehavior(.basedOnSize, axes: .horizontal)
        .scrollClipDisabled()
      }
      SystemRefused(system: system, model: model)
    }
    .foregroundStyle(Tint.ink)
    .frame(maxWidth: .infinity, alignment: .leading)
    .padding(.horizontal, Space.l).padding(.vertical, Space.m)
    .ground(.card).clipped(to: .card).padding(.horizontal, Space.page)
    .accessibilityElement(children: .contain)
  }
}

private struct SystemPagePill: View {
  let page: SystemPagePlace
  let system: SystemView
  let model: SystemsModel
  @Environment(KeptViewsModel.self) private var kept: KeptViewsModel?

  var body: some View {
    let isKept = page.viewId.flatMap { kept?.view($0) } != nil
    Pill(.pale, size: .small, id: "systems.page.\(system.slug).\(page.name)") {
      Task { await model.open(page, of: system, isKept: isKept) }
    } words: {
      Text(verbatim: MarkedText.legible(page.title)).lineLimit(1)
    }
    .disabled(page.viewId == nil || (!isKept && !model.canAct))
  }
}

/// How it stands. Where that can be changed here, a tap offers it.
struct SystemSwitch: View {
  let system: SystemView
  let model: SystemsModel

  var body: some View {
    InlinePill(SystemWords.state(system), id: "systems.switch.\(system.slug)") {
      SystemStates(system: system, model: model)
    }
    .disabled(!model.canAct || model.busy != nil)
  }
}

/// What the owner can make of its state, for the word on its card and the menu of its page.
struct SystemStates: View {
  let system: SystemView
  let model: SystemsModel

  var body: some View {
    switch system.state {
    case .on:
      act(SystemWords.pause, "pause", .pause)
      act(SystemWords.stop, "stop", .stop)
    case .paused, .held, .stopped: act(SystemWords.goOn, "play", .resume)
    case .removed: act(SystemWords.bringBack, "arrow.uturn.backward", .restore)
    case .unknown: EmptyView()
    }
  }

  private func act(
    _ words: String, _ symbol: String, _ state: SystemStateRequest.State
  ) -> some View {
    Button(words, systemImage: symbol) { Task { await model.set(system, state) } }
  }
}

/// Why the last act on it was not done.
struct SystemRefused: View {
  let system: SystemView
  let model: SystemsModel

  var body: some View {
    if let refused = model.refused[system.place] {
      Text(address: refused).font(Letters.second).foregroundStyle(Tint.danger)
        .fixedSize(horizontal: false, vertical: true).accessibilityIdentifier("systems.refused")
      if let state = model.secondYes[system.place] {
        WordButton("\(SystemWords.evenSo)", .danger, id: "systems.evenSo") {
          Task { await model.set(system, state, evenSo: true) }
        }
        .frame(minHeight: Size.touch).disabled(!model.canAct || model.busy != nil)
      }
    }
  }
}

private struct SystemNews: Equatable {
  let news: Int
  let line: LineNews
}

extension View {
  /// Reads again when the Mac is back, and when it says that a system ran or changed.
  func followsSystems(_ stage: Stage, _ load: @escaping @MainActor () async -> Void) -> some View {
    let news = (stage.host as? Workspace)?.news.systems ?? 0
    return task(id: SystemNews(news: news, line: LineNews(stage.host))) { await load() }
  }
}

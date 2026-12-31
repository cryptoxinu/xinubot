import Look
import SwiftUI
import XinuCards
import XinuCompat
import XinuKit
import XinuProtocol
import XinuSync

/// One system: what it is for, its pages, its book, and what it does when.
enum SystemSurface: Surface {
  static let id = "system"
  static let opensAsPage = true

  static func route(_ system: SystemView) -> SurfaceRoute {
    SurfaceRoute(surface: id, parameters: ["bot": system.bot, "slug": system.slug])
  }

  static func screen(_ parameters: [String: String], _ context: SurfaceContext) -> some View {
    Group {
      if let bot = parameters["bot"], let slug = parameters["slug"] {
        SystemPageView(SystemsModel(bot: bot, stage: context.stage), slug)
      }
    }
  }
}

struct SystemPageView: View {
  @State private var model: SystemsModel
  private let slug: Slug
  @Environment(\.botFaces) private var faces
  @Environment(KeptViewsModel.self) private var kept: KeptViewsModel?

  init(_ model: SystemsModel, _ slug: Slug) {
    _model = State(initialValue: model)
    self.slug = slug
  }

  private var stage: Stage { model.stage }
  private var face: BotFace {
    faces.first { $0.slug == model.bot }
      ?? model.bot.map { BotFace(slug: $0, name: Words.space($0)) } ?? .app
  }

  var body: some View {
    let page = model.bot.flatMap { model.page($0, slug) }
    let system = page?.system
    return SidePage(
      "\(system.map { MarkedText.legible($0.name) } ?? "System")", id: "system", isList: true
    ) {
      if let system {
        VStack(alignment: .leading, spacing: Space.l) {
          OutOfReach(host: stage.host, age: model.age, problem: model.problem, now: model.now)
            .padding(.horizontal, -Space.page)
          head(system)
          if let book = system.book { SystemBookCard(book: book) }
        }
        .padding(.horizontal, Space.page).padding(.top, Space.l)
        if let closed = system.closedBooks, !closed.isEmpty { earlier(closed) }
        if let pages = system.pages, !pages.isEmpty { shown(pages, system) }
        steps(system, runs: page?.runs ?? [])
        Text(verbatim: SystemWords.reach(system)).font(Letters.small).foregroundStyle(Tint.text2)
          .fixedSize(horizontal: false, vertical: true)
          .frame(maxWidth: .infinity, alignment: .leading)
          .padding(.horizontal, Space.page).padding(.top, Space.l)
      } else if let problem = model.problem {
        Hero(face, state: .asleep, title: Text("System unavailable"), line: Text(address: problem))
          .padding(.top, Space.xxl)
        Pill("Try again", size: .large, id: "system.retry") { Task { await load() } }
          .padding(.top, Space.xl)
      } else if model.isLoaded {
        Hero(face, title: Text("This system is no longer there")).padding(.top, Space.xxl)
      } else {
        ComingRows("Loading the system")
      }
    } buttons: {
      if let system, let act = main(system) {
        Pill(size: .large, id: "system.main") {
          Task { await model.set(system, act) }
        } words: {
          Text(verbatim: act == .restore ? SystemWords.bringBack : SystemWords.goOn)
        }
        .disabled(!model.canAct || model.busy != nil)
      }
    } tools: {
      if let system { menu(system) }
    }
    .refreshable { await load() }
    .followsSystems(stage) { await load() }
  }

  private func load() async {
    await model.load()
    if let bot = model.bot { await model.loadRuns(bot, slug) }
  }

  /// Only one that stands still has something to press at the foot.
  private func main(_ system: SystemView) -> SystemStateRequest.State? {
    switch system.state {
    case .paused, .held, .stopped: .resume
    case .removed: .restore
    case .on, .unknown: nil
    }
  }

  @ViewBuilder private func head(_ system: SystemView) -> some View {
    Abreast(alignment: .center, spacing: Space.s) {
      HStack(spacing: Space.s) {
        Avatar(face, size: Size.Avatar.header).accessibilityHidden(true)
        Text(verbatim: face.name).font(Letters.message.medium)
      }
      .frame(maxWidth: .infinity, alignment: .leading)
      SystemSwitch(system: system, model: model)
    }
    Text(verbatim: MarkedText.legible(system.purpose)).font(Letters.lead)
      .fixedSize(horizontal: false, vertical: true).accessibilityIdentifier("system.purpose")
    if let words = system.healthWords {
      NoteLine(
        symbol: "exclamationmark.triangle", text: Text(verbatim: MarkedText.legible(words))
      )
      .accessibilityIdentifier("system.health")
    }
    SystemRefused(system: system, model: model)
  }

  private func earlier(_ books: [SystemBook]) -> some View {
    VStack(alignment: .leading, spacing: 0) {
      GroupLabel("\(SystemWords.earlierBooks)").padding(.top, Space.m)
      ForEach(Array(books.enumerated()), id: \.offset) { _, book in
        ListRow(
          Text(verbatim: "\(book.value) \(book.currency)"),
          line: Text(verbatim: SystemWords.closed(book)), isWhole: true
        ) {
          EmptyView()
        } end: {
          EmptyView()
        }
        .accessibilityElement(children: .combine)
      }
    }
    .accessibilityIdentifier("system.earlierBooks")
  }

  // MARK: Its pages

  @ViewBuilder private func shown(_ pages: [SystemPagePlace], _ system: SystemView) -> some View {
    let tiles = pages.filter { $0.viewId.flatMap { kept?.view($0) } != nil }
    GroupLabel("Pages").padding(.top, Space.m)
    if !tiles.isEmpty {
      ScrollView(.horizontal) {
        HStack(alignment: .top, spacing: Space.s) {
          ForEach(tiles, id: \.name) { page in
            if let view = page.viewId.flatMap({ kept?.view($0) }) {
              Button {
                Task { await model.open(page, of: system, isKept: true) }
              } label: {
                KeptTile(view: view, bot: face, stage: stage)
              }
              .buttonStyle(RowStyle())
              .accessibilityIdentifier("system.page.\(page.name)")
            }
          }
        }
        .padding(.horizontal, Space.page).padding(.vertical, Space.xs)
      }
      .scrollIndicators(.hidden).scrollClipDisabled()
    }
    ForEach(pages.filter { page in !tiles.contains { $0.name == page.name } }, id: \.name) {
      page in
      Button {
        Task { await model.open(page, of: system, isKept: false) }
      } label: {
        ListRow(
          Text(verbatim: MarkedText.legible(page.title)),
          line: Text(verbatim: SystemWords.page(page, now: model.now)), isBeside: true
        ) {
          EmptyView()
        } end: {
          if page.viewId != nil {
            Image(systemName: page.removed == true ? "arrow.uturn.backward" : "chevron.right")
              .font(Letters.chevron).accessibilityHidden(true)
          }
        }
        .multilineTextAlignment(.leading)
      }
      .buttonStyle(RowStyle()).disabled(page.viewId == nil || !model.canAct)
      .accessibilityHint(page.removed == true ? "Brings it back and opens it" : "Opens it")
      .accessibilityIdentifier("system.page.\(page.name)")
    }
  }

  // MARK: What it does

  @ViewBuilder private func steps(_ system: SystemView, runs: [SystemRun]) -> some View {
    GroupLabel("What it does").padding(.top, Space.m)
    ForEach(system.steps, id: \.name) { step in
      let about = SystemWords.about(step)
      ListRow(
        Text(verbatim: SystemWords.when(step)), line: about.map { Text(verbatim: $0) },
        isWhole: true
      ) {
        EmptyView()
      } end: {
        if step.byHand, system.state == .on {
          WordButton("\(SystemWords.runNow)", .ink, id: "system.run.\(step.name)") {
            Task { await model.start(step, of: system) }
          }
          .disabled(!model.canAct || model.busy != nil || step.held != nil)
        }
      }
      .accessibilityElement(children: .contain)
    }
    if !runs.isEmpty {
      RunMarks(runs: runs).padding(.horizontal, Space.page).padding(.top, Space.s)
    }
  }

  private func menu(_ system: SystemView) -> some View {
    Menu {
      Button(SystemWords.sayIt, systemImage: "text.bubble") {
        Task { await model.sayInWords(system) }
      }
      if let thread = system.threadId {
        Button("Open its chat", systemImage: "bubble") { stage.talk = thread }
      }
      Divider()
      Group {
        SystemStates(system: system, model: model)
        if system.canRollBack {
          Button(SystemWords.rollBack, systemImage: "clock.arrow.circlepath") {
            Task { await model.set(system, .rollback) }
          }
        }
        if system.state != .removed {
          Divider()
          Button(SystemWords.remove, systemImage: "trash", role: .destructive) {
            Task { await model.set(system, .remove) }
          }
        }
      }
      .disabled(!model.canAct || model.busy != nil)
    } label: {
      RoundLabel("More", "ellipsis")
    }
    .menuIndicator(.hidden).buttonStyle(.plain).help("More")
    .accessibilityIdentifier("system.menu")
  }
}

/// What the play money is worth, beside the same money in one thing.
private struct SystemBookCard: View {
  let book: SystemBook

  var body: some View {
    VStack(alignment: .leading, spacing: Space.s) {
      Abreast(alignment: .firstTextBaseline, spacing: Space.s) {
        Text(verbatim: "\(book.value) \(book.currency)").titleLetters()
          .frame(maxWidth: .infinity, alignment: .leading)
        Text(verbatim: SystemWords.days(book)).font(Letters.small).foregroundStyle(Tint.text2)
      }
      Text(verbatim: "From \(book.start). In cash \(book.cash).").font(Letters.second)
        .foregroundStyle(Tint.text2)
      if let against = book.against {
        Hairline()
        Abreast(alignment: .firstTextBaseline, spacing: Space.s) {
          Text(verbatim: "The same money in \(MarkedText.legible(against.instrument))")
            .frame(maxWidth: .infinity, alignment: .leading)
          Text(verbatim: against.value).monospacedDigit()
        }
        .font(Letters.second)
      }
      ForEach(book.held, id: \.instrument) { held in
        Hairline()
        Abreast(alignment: .firstTextBaseline, spacing: Space.s) {
          Text(verbatim: "\(held.quantity) \(MarkedText.legible(held.instrument))")
            .frame(maxWidth: .infinity, alignment: .leading)
          if let value = held.value { Text(verbatim: value).monospacedDigit() }
        }
        .font(Letters.second)
      }
      Text(verbatim: MarkedText.legible(book.note)).font(Letters.small).foregroundStyle(Tint.text2)
        .fixedSize(horizontal: false, vertical: true)
    }
    .foregroundStyle(Tint.ink)
    .padding(.horizontal, Space.l).padding(.vertical, Space.card)
    .frame(maxWidth: .infinity, alignment: .leading).ground(.card)
    .accessibilityElement(children: .combine).accessibilityIdentifier("system.book")
  }
}

/// The last runs as marks, the newest at the right: full where the owner was told something, a ring where there was
/// nothing to tell.
private struct RunMarks: View {
  let runs: [SystemRun]
  private static let most = 30

  var body: some View {
    // The Mac gives the newest first or last. By their time they stand in one order.
    let last = Array(runs.sorted { $0.at < $1.at }.suffix(Self.most))
    VStack(alignment: .leading, spacing: Space.s) {
      HStack(spacing: Space.xs) {
        ForEach(Array(last.enumerated()), id: \.offset) { _, run in mark(run.result) }
      }
      .accessibilityHidden(true)
      Text(verbatim: SystemWords.runs(last)).font(Letters.small).foregroundStyle(Tint.text2)
        .fixedSize(horizontal: false, vertical: true)
    }
    .frame(maxWidth: .infinity, alignment: .leading)
    .accessibilityElement(children: .combine).accessibilityIdentifier("system.runs")
  }

  private func mark(_ result: SystemRun.Result) -> some View {
    Group {
      switch result {
      case .report: Circle().fill(Tint.ink)
      case .failed: Circle().fill(Tint.danger)
      case .nothing, .unknown: Circle().strokeBorder(Tint.faint, lineWidth: Size.line * 2)
      }
    }
    .frame(minWidth: 0, maxWidth: Size.House.dot, minHeight: 0, maxHeight: Size.House.dot)
    .aspectRatio(1, contentMode: .fit)
  }
}

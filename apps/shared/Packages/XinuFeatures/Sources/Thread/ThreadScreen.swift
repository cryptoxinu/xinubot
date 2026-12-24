import SwiftUI
import XinuCards
import XinuCompat
import XinuProtocol
import XinuStore
import XinuSync

/// One thread with one bot.
public struct ThreadScreen: View {
  @State private var model: ThreadModel
  private let bot: BotFace
  private let threads: [ThreadSummary]
  private let stage: Stage
  private let workspace: Workspace
  private let openThread: (ThreadId) -> Void
  @State private var isAtEnd = true
  /// The end stays in view while the thread grows. Only the owner's own finger stops that.
  @State private var follows = true
  @State private var isScrolling = false
  @State private var position = ScrollPosition(edge: .bottom)
  @Environment(\.scenePhase) private var scenePhase

  public init(
    _ id: ThreadId, bot: BotFace, threads: [ThreadSummary], stage: Stage, workspace: Workspace,
    openThread: @escaping (ThreadId) -> Void
  ) {
    _model = State(initialValue: ThreadModel(id, workspace: workspace, catalog: stage.catalog))
    self.bot = bot
    self.threads = threads
    self.stage = stage
    self.workspace = workspace
    self.openThread = openThread
  }

  public var body: some View {
    timeline
      .overlay(alignment: .bottom) { if !isAtEnd { toTheEnd } }
      .overlay { if model.isLoaded, model.rows.isEmpty, live == nil { empty } }
      .safeAreaInset(edge: .top, spacing: 0) { LinkBanner(workspace: workspace) }
      .safeAreaInset(edge: .bottom, spacing: 0) {
        Composer(model: model, botName: bot.name, openThread: openThread) { toEnd() }
      }
      .background(Tint.canvas)
      .toolbar { bar }
      .inlineTitle()
      .task { await model.follow() }
      .onChange(of: stage.wish, initial: true) { _, wish in
        guard let wish, wish.bot == bot.slug else { return }
        stage.wish = nil
        model.take(wish)
      }
      .task(id: ReadKey(seq: model.content.lastSeq, isAtEnd: isAtEnd, phase: scenePhase)) {
        guard isAtEnd, scenePhase == .active else { return }
        try? await Task.sleep(for: .seconds(1))
        if !Task.isCancelled { await model.readToTheEnd() }
      }
  }

  private struct ReadKey: Equatable {
    let seq: Int?
    let isAtEnd: Bool
    let phase: ScenePhase
  }

  private var live: LiveText? { workspace.live.byThread[model.id] }

  // MARK: The timeline

  private var timeline: some View {
    ScrollView {
      LazyVStack(alignment: .leading, spacing: Space.l) {
        if model.isLoadingOlder { ProgressView().frame(maxWidth: .infinity) }
        ForEach(model.rows) { row in
          TimelineRowView(row: row, model: model, bot: bot, stage: stage, live: live)
        }
        // Words without a stored message yet. When it comes, its row takes over.
        if let live, !model.content.messages.contains(where: { $0.id == live.id }) {
          LiveWords(live: live, bot: bot, startsTurn: startsTurn).id(live.id)
        }
        if model.isRunning, let run = model.content.run, live == nil {
          WorkingLine(bot: bot, run: run, startsTurn: startsTurn).id("working")
            .transition(.opacity)
        }
        if model.stopWaits {
          let words = String(localized: "Stops as soon as there is a connection")
          QuietLine(line: MessageLine(words), stage: stage).id("stop waits")
            .accessibilityIdentifier("thread.stop_waits")
        }
      }
      .font(Letters.message)
      .padding(.horizontal, Space.l)
      .padding(.vertical, Space.m)
      .frame(maxWidth: Size.reading + Space.xxl)
      .frame(maxWidth: .infinity)
    }
    .scrollPosition($position)
    .defaultScrollAnchor(.bottom)
    // A short talk starts at the top.
    .defaultScrollAnchor(.top, for: .alignment)
    // New words push the text up only while the end is in view. Whoever reads further up is left alone.
    .defaultScrollAnchor(follows ? .bottom : .top, for: .sizeChanges)
    .onScrollPhaseChange { _, phase in
      isScrolling = phase == .tracking || phase == .interacting || phase == .decelerating
      if phase == .idle { follows = isAtEnd }
    }
    .scrollDismissesKeyboard(.interactively)
    .onScrollGeometryChange(for: Edges.self) { geometry in
      Edges(
        isAtEnd: geometry.visibleRect.maxY >= geometry.contentSize.height - Size.touch,
        isAtStart: geometry.contentOffset.y < Size.reading,
        room: geometry.containerSize.height - geometry.contentInsets.bottom,
        length: geometry.contentSize.height)
    } action: { old, edges in
      isAtEnd = edges.isAtEnd
      if isScrolling {
        follows = edges.isAtEnd
      } else if follows, old.room != edges.room || old.length != edges.length {
        position.scrollTo(edge: .bottom)
      }
      if edges.isAtStart, !edges.isAtEnd { Task { await model.loadOlder() } }
    }
    .environment(
      \.openURL,
      OpenURLAction { url in
        stage.follow(url)
        return .handled
      }
    )
    .accessibilityIdentifier("thread")
  }

  private struct Edges: Equatable {
    let isAtEnd: Bool
    let isAtStart: Bool
    let room: CGFloat
    let length: CGFloat
  }

  private func toEnd() {
    follows = true
    withAnimation(Motion.settle) { position.scrollTo(edge: .bottom) }
  }

  /// The last thing in the thread was not this bot's, so its next words need its name.
  private var startsTurn: Bool {
    switch model.rows.last {
    case .message(let message, _): message.role != .bot
    case .card: false
    default: true
    }
  }

  private var toTheEnd: some View {
    Button(action: toEnd) {
      IconLabel("Go to the end", "chevron.down")
    }
    .buttonStyle(.plain)
    .floating(.button)
    .padding(.bottom, Space.s)
    .transition(.opacity)
    .accessibilityIdentifier("thread.to_end")
  }

  private var empty: some View {
    VStack(spacing: Space.m) {
      Face(bot, size: Size.faceLarge)
      Text(bot.name).font(Letters.page)
      Text("Write a message to begin.").font(Letters.text).foregroundStyle(Tint.quiet)
    }
    .accessibilityElement(children: .combine)
  }

  // MARK: The bar

  @ToolbarContentBuilder private var bar: some ToolbarContent {
    ToolbarItem(placement: .principal) {
      BotTitle(bot, line: subtitle).lineLimit(1)
        .padding(.leading, Space.xs).padding(.trailing, Space.m).padding(.vertical, Space.xs)
        // Words of the thread pass below it.
        .floating(.title)
        .dynamicTypeSize(...DynamicTypeSize.xLarge)
        .accessibilityIdentifier("thread.title")
    }
    ToolbarItem(placement: .primaryAction) {
      Menu {
        Button("New thread", systemImage: "square.and.pencil") { startThread() }
          .disabled(!workspace.link.isLive)
        Button(TaskWords.title(bot.name), systemImage: "list.bullet.rectangle") {
          Task { await stage.perform(CanDoSurface.open(bot), card: nil) }
        }
        .accessibilityIdentifier("thread.can_do")
        if threads.count > 1 {
          Section("Threads") {
            ForEach(threads) { summary in
              Button {
                openThread(summary.id)
              } label: {
                Label(
                  summary.thread.title.isEmpty ? "No title" : summary.thread.title,
                  systemImage: summary.id == model.id ? "checkmark" : "bubble")
              }
            }
          }
        }
      } label: {
        Label("Threads", systemImage: "bubble.left.and.bubble.right")
      }
      .accessibilityIdentifier("thread.menu")
    }
  }

  private var subtitle: String {
    let title = model.content.thread?.title ?? ""
    let labels = Words.labels(model.content.thread?.labels)
    return ([title.isEmpty ? nil : title].compactMap(\.self) + labels).joined(separator: " · ")
  }

  private func startThread() {
    guard let thread = model.content.thread else { return }
    Task {
      do {
        openThread(try await workspace.newThread(bot: thread.bot, space: thread.space).id)
      } catch { stage.problem = Words.problem(error) }
    }
  }
}

private struct TimelineRowView: View {
  let row: TimelineRow
  let model: ThreadModel
  let bot: BotFace
  let stage: Stage
  let live: LiveText?

  var body: some View {
    switch row {
    case .moment(let at): MomentLine(at: at, now: model.workspace.now())
    case .message(let message, let startsTurn):
      if let live, live.id == message.id {
        LiveWords(live: live, bot: bot, startsTurn: startsTurn)
      } else {
        MessageView(
          message: message, bot: bot, startsTurn: startsTurn, stage: stage, quote: model.quote)
      }
    case .line(_, _, let line): QuietLine(line: line, stage: stage)
    case .card(let card): ThreadCard(card: card, model: model, bot: bot, stage: stage)
    case .waiting(let item):
      WaitingMessage(item: item, stage: stage, outbox: model.workspace.outbox)
    case .ended(let run): SystemLine(text: Text(WorkingLine.ending(run)))
    }
  }
}

/// A card in a thread. It counts as seen after a second on the screen.
private struct ThreadCard: View {
  let card: CardRecord
  let model: ThreadModel
  let bot: BotFace
  let stage: Stage
  @State private var isVisible = false
  @Environment(\.scenePhase) private var scenePhase

  var body: some View {
    TimelineView(.periodic(from: .now, by: 30)) { _ in
      CardFrame(
        card: card, status: model.status(of: card, now: model.workspace.now()), bot: bot,
        stage: stage, labels: model.content.thread?.labels, thisDevice: model.workspace.deviceId)
    }
    .onScrollVisibilityChange(threshold: 0.5) { isVisible = $0 }
    .task(id: isVisible && scenePhase == .active) {
      guard isVisible, scenePhase == .active else { return }
      try? await Task.sleep(for: .seconds(1))
      if !Task.isCancelled { await model.saw(card) }
    }
  }
}

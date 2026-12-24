import Look
import SwiftUI
import XinuCards
import XinuCompat
import XinuProtocol
import XinuStore
import XinuSync

/// One thread with one bot.
public struct ThreadScreen: View {
  @State private var model: ThreadModel
  private let bot: BotLook
  private let state: AvatarState
  private let threads: [ThreadSummary]
  private let stage: Stage
  private let workspace: Workspace
  private let openThread: (ThreadId) -> Void
  private let openBot: () -> Void
  @State private var isAtEnd = true
  /// The end stays in view while the thread grows. Only the owner's own finger stops that.
  @State private var follows = true
  @State private var isScrolling = false
  @State private var reading = Reading()
  @State private var position = ScrollPosition(edge: .bottom)
  @Environment(\.scenePhase) private var scenePhase
  @Environment(\.dismiss) private var dismiss
  /// The window of the Mac.
  @Environment(Desk.self) private var desk: Desk?
  @State private var dropped: [URL] = []
  @Environment(\.accessibilityReduceMotion) private var reduceMotion

  public init(
    _ id: ThreadId, bot: BotLook, state: AvatarState, threads: [ThreadSummary], stage: Stage,
    workspace: Workspace, openThread: @escaping (ThreadId) -> Void,
    openBot: @escaping () -> Void
  ) {
    _model = State(initialValue: ThreadModel(id, workspace: workspace))
    self.bot = bot
    self.state = state
    self.openBot = openBot
    self.threads = threads
    self.stage = stage
    self.workspace = workspace
    self.openThread = openThread
  }

  public var body: some View {
    timeline
      .overlay(alignment: .bottom) { if !isAtEnd { toTheEnd } }
      .overlay { if model.isLoaded, model.rows.isEmpty, live == nil { empty } }
      .safeAreaBar(edge: .top, spacing: 0) {
        VStack(spacing: Space.ten) {
          header
          LinkBanner(workspace: workspace)
        }
        .padding(.bottom, Space.s)
      }
      .safeAreaBar(edge: .bottom, spacing: 0) {
        Composer(model: model, botName: bot.name, dropped: $dropped, openThread: openThread) {
          toEnd()
        }
      }
      .background(Tint.canvas)
      .dropDestination(for: URL.self) { urls, _ in
        dropped = urls.filter(\.isFileURL)
      }
      .task { await model.follow() }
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
      LazyVStack(alignment: .leading, spacing: 0) {
        ForEach(model.items) { item in
          TimelineRowView(row: item.row, model: model, bot: bot, stage: stage, live: live)
            .padding(.top, item.space)
            .transition(.arriving(reduceMotion))
            .onGeometryChange(for: CGRect.self) {
              $0.frame(in: .scrollView)
            } action: {
              reading.rows[item.id] = $0
            }
            .onDisappear { reading.rows[item.id] = nil }
        }
        // Words without a stored message yet. When it comes, its row takes over.
        if let live, !model.content.messages.contains(where: { $0.id == live.id }) {
          LiveWords(live: live, bot: bot).padding(.top, space(.bot)).id(live.id)
        }
        if model.isRunning, !showsSteps, let run = model.content.run, live == nil {
          WorkingLine(bot: bot, run: run).padding(.top, Space.turn).id("working")
            .transition(.opacity)
        }
      }
      .font(Letters.message)
      .padding(.horizontal, Compat.isPhone ? Space.chatSide : Space.xl)
      .padding(.top, Compat.isPhone ? Size.headerFade : Size.Mac.talkTop)
      .padding(.bottom, Space.turn)
      .frame(maxWidth: Size.column + 2 * Space.xl)
      .frame(maxWidth: .infinity)
      // It takes no room, or the words below it would move.
      .overlay(alignment: .top) {
        if model.isLoadingOlder { ProgressView().controlSize(.small).padding(.top, Space.s) }
      }
    }
    .scrollPosition($position)
    // The system leaves out changes that come in one frame, and with them a step to the end. So this looks again.
    .task(id: follows && !isAtEnd) {
      if follows, !isAtEnd, reading.isPulledAway() { follows = false }
      while follows, !isAtEnd {
        try? await Task.sleep(for: .milliseconds(50))
        guard !Task.isCancelled else { return }
        if !reading.isGliding { position.scrollTo(edge: .bottom) }
      }
    }
    // Older words came in above. A row that is being read stays where it is, in the same step.
    .onChange(of: model.items.first?.id) { old, _ in
      guard old != nil, !follows, let row = reading.row else { return }
      position.scrollTo(id: row.id, anchor: row.anchor)
    }
    .defaultScrollAnchor(.bottom)
    // A short talk starts at the top.
    .defaultScrollAnchor(.top, for: .alignment)
    // New words push the text up only while the end is in view. Whoever reads further up is left alone.
    .defaultScrollAnchor(follows ? .bottom : .top, for: .sizeChanges)
    .onScrollPhaseChange { _, phase in
      let wasScrolling = isScrolling
      isScrolling = phase == .tracking || phase == .interacting || phase == .decelerating
      if wasScrolling, phase == .idle { follows = isAtEnd }
    }
    .scrollDismissesKeyboard(.interactively)
    .onScrollGeometryChange(for: Edges.self) { geometry in
      Edges(
        isAtEnd: geometry.visibleRect.maxY >= geometry.contentSize.height - Size.touch,
        isAtStart: geometry.contentOffset.y < Size.column,
        top: geometry.contentOffset.y + geometry.contentInsets.top,
        room: geometry.containerSize.height - geometry.contentInsets.bottom,
        length: geometry.contentSize.height)
    } action: { old, edges in
      isAtEnd = edges.isAtEnd
      // Not the size of `old`: a change in between may have been left out.
      let onlyMoved = reading.room == edges.room && reading.length == edges.length
      if !onlyMoved { reading.changed = .now }
      (reading.room, reading.length) = (edges.room, edges.length)
      // The bar at the side and the keys of a Mac scroll without a gesture. A move right after a change of size is the
      // system's own.
      let isOwnMove = onlyMoved && edges.top < old.top && reading.isSettled
      if isScrolling || isOwnMove {
        follows = edges.isAtEnd
      } else if follows, !onlyMoved {
        position.scrollTo(edge: .bottom)
      } else if onlyMoved, edges.isAtEnd {
        follows = true
      }
      if edges.isAtStart, !edges.isAtEnd, !follows { Task { await model.loadOlder() } }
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

  /// Where the rows on screen are. No view is drawn from it, so it may change with every frame.
  @MainActor private final class Reading {
    var rows: [String: CGRect] = [:]
    var room: CGFloat = 0
    var length: CGFloat = 0
    var changed = ContinuousClock.now
    var isSettled: Bool { ContinuousClock.now - changed > .milliseconds(300) }
    private var pulls: [ContinuousClock.Instant] = []

    /// The system moves a text off its end once or twice. Whoever does it again and again within a second is the owner.
    func isPulledAway() -> Bool {
      let now = ContinuousClock.now
      pulls = pulls.filter { now - $0 < .seconds(1) } + [now]
      return pulls.count > 3
    }

    /// The owner asked for the end, and the text is on its way there.
    private var glide: ContinuousClock.Instant?
    var isGliding: Bool { glide.map { ContinuousClock.now - $0 < .milliseconds(600) } ?? false }

    func reachesForEnd() {
      glide = .now
      pulls = []
    }

    /// The first row that is seen whole, and the point of it that lies at the same point of the screen.
    var row: (id: String, anchor: UnitPoint)? {
      rows.filter { $0.value.minY >= 0 && $0.value.maxY <= room }
        .min { $0.value.minY < $1.value.minY }
        .map { ($0.key, UnitPoint(x: 0, y: $0.value.minY / max(room - $0.value.height, 1))) }
    }
  }

  private struct Edges: Equatable {
    let isAtEnd: Bool
    let isAtStart: Bool
    let top: CGFloat
    let room: CGFloat
    let length: CGFloat
  }

  private func toEnd() {
    follows = true
    reading.reachesForEnd()
    withAnimation(Motion.settle) { position.scrollTo(edge: .bottom) }
  }

  /// A card at the end of the talk names every step already.
  private var showsSteps: Bool {
    guard case .card(let card) = model.rows.last, card.state == .open else { return false }
    if case .progress = card.body { return true } else { return false }
  }

  /// Above words that no stored row stands for yet.
  private func space(_ side: Timeline.Side) -> CGFloat {
    model.rows.last.map { Timeline.space(after: Timeline.side($0), before: side) } ?? 0
  }

  private var toTheEnd: some View {
    RoundButton("Go to the end", "chevron.down", id: "thread.to_end", action: toEnd)
      .padding(.bottom, Space.s)
      .transition(.opacity)
  }

  private var empty: some View {
    Hero(
      bot, state: state, title: Text(verbatim: bot.name),
      line: Text("Write a message to begin."))
  }

  // MARK: The header

  private var header: some View {
    HeaderBar {
      if Compat.isPhone {
        RoundButton("Back", "chevron.left", id: "header.back") { dismiss() }
      }
    } middle: {
      NamePill(bot, state: state, line: task, id: "thread.title", action: openBot)
    } trailing: {
      if let desk, desk.hasScreen(Desk.computer) {
        ComputerButton(bot: bot, isOpen: desk.panel?.surface == Desk.computer) {
          desk.togglePanel(Desk.computer)
        }
      }
      Menu {
        if let desk, desk.hasScreen(Desk.canDo), let slug = model.content.thread?.bot {
          Button("What \(bot.name) can do", systemImage: "bolt") {
            desk.showAbilities(of: slug)
          }
        }
        Button("New thread", systemImage: "square.and.pencil") { startThread() }
          .disabled(!workspace.link.isLive)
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
        let labels = Words.labels(model.content.thread?.labels)
        if !labels.isEmpty { Section { Text(verbatim: labels.joined(separator: " · ")) } }
      } label: {
        RoundLabel("More", "ellipsis")
      }
      .menuIndicator(.hidden).buttonStyle(.plain).help("More")
      .accessibilityIdentifier("thread.menu")
    }
  }

  /// What the bot works on, while it does. The line of progress names the step.
  private var task: String? {
    guard model.isRunning, model.content.run?.state != .queued else { return nil }
    let title = model.content.thread?.title ?? ""
    return title.isEmpty ? "Working" : title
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
  let bot: BotLook
  let stage: Stage
  let live: LiveText?

  var body: some View {
    switch row {
    case .moment(let at):
      EventLine(Text(verbatim: Words.stamp(Date(millis: at), now: model.workspace.now())))
        .accessibilityAddTraits(.isHeader)
    case .message(let message):
      if let live, live.id == message.id {
        LiveWords(live: live, bot: bot)
      } else {
        MessageView(message: message, stage: stage, quote: model.quote)
      }
    case .card(let card):
      TalkSide(isOwner: false, isCard: true) {
        ThreadCard(card: card, model: model, bot: bot, stage: stage)
          .frame(maxWidth: Compat.isPhone ? nil : Size.macCard, alignment: .leading)
      }
    case .waiting(let item):
      WaitingMessage(
        item: item, stage: stage, outbox: model.workspace.outbox,
        isLive: model.workspace.link.isLive)
    case .ended(let run): EventLine(Text(WorkingLine.ending(run)))
    }
  }
}

/// A card in a thread. It counts as seen after a second on the screen.
private struct ThreadCard: View {
  let card: CardRecord
  let model: ThreadModel
  let bot: BotLook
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

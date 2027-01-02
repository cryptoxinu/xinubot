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
  private let bot: BotFace
  private let state: AvatarState
  private let threads: [ThreadSummary]
  /// Every bot there is: one of them may have been called into this talk.
  private let bots: [BotRecord]
  private let stage: Stage
  private let workspace: Workspace
  /// The Mac is not ready, so there is nothing to write yet.
  private let isBlocked: Bool
  private let openThread: (ThreadId) -> Void
  private let go: (Place) -> Void
  private let openBot: () -> Void
  @State private var isAtEnd = true
  /// Something of the last row still lies below the field, and no finger put it there.
  @State private var isCovered = false
  /// The end stays in view while the thread grows. Only the owner's own finger stops that.
  @State private var end: KeptEnd
  @State private var scroll = ScrollPhase.idle
  @State private var macEnd = MacEnd()
  @State private var kept: CGFloat = 0
  /// All of them: after a lock the talk can open before its bot is known.
  @State private var computers: [ComputerInfo] = []
  @State private var position: ScrollPosition
  /// The talk is on its way to what was found.
  @State private var seeks = 0
  /// Where the owner was reading, until the talk stands there again.
  @State private var wanted: ReadingPlace?
  @State private var handle: ScrollHandle
  @State private var inView: RowsInView
  @Environment(\.scenePhase) private var scenePhase
  @Environment(\.talkGear) private var talkGear
  @Environment(\.dismiss) private var dismiss
  /// The window of the Mac.
  @Environment(Desk.self) private var desk: Desk?
  @Environment(\.ownFind) private var ownFind
  @Environment(KeptViewsModel.self) private var keptViews: KeptViewsModel?
  @State private var dropped: [URL] = []
  @State private var textOrders = TextOrderMessages()
  /// The talk that is being saved as a file.
  @State private var saving: ThreadId?
  @Environment(\.accessibilityReduceMotion) private var reduceMotion

  init(
    _ id: ThreadId, bot: BotFace, state: AvatarState, threads: [ThreadSummary],
    bots: [BotRecord] = [], stage: Stage, workspace: Workspace, isBlocked: Bool = false,
    reading: ReadingPlace? = nil,
    openThread: @escaping (ThreadId) -> Void, go: @escaping (Place) -> Void = { _ in },
    openBot: @escaping () -> Void
  ) {
    let model = ThreadModel(
      id, workspace: workspace, catalog: stage.catalog, reach: reading?.reach ?? 0)
    _model = State(initialValue: model)
    _wanted = State(initialValue: reading)
    _end = State(initialValue: KeptEnd(follows: reading == nil))
    _position = State(
      initialValue: reading == nil
        ? ScrollPosition(edge: .bottom) : ScrollPosition(idType: String.self))
    let handle = ScrollHandle()
    _handle = State(initialValue: handle)
    let inView = RowsInView(handle)
    model.pageComes = { [line = inView.line] in line.comes($0) }
    _inView = State(initialValue: inView)
    self.bot = bot
    self.state = state
    self.openBot = openBot
    self.threads = threads
    self.bots = bots
    self.stage = stage
    self.workspace = workspace
    self.isBlocked = isBlocked
    self.openThread = openThread
    self.go = go
  }

  public var body: some View {
    let key = readKey
    timeline
      .overlay(alignment: .bottom) { if !isAtEnd { toTheEnd } }
      .overlay { if isEmpty { empty } }
      .safeAreaBar(edge: .top, spacing: 0) {
        VStack(spacing: Space.ten) {
          header
          if let find, find.isOpen {
            FindBar(find: find, thread: model.id, workspace: workspace) {
              if let desk { desk.write() } else { find.giveBack() }
            }
          }
          LinkBanner(workspace: workspace, stage: stage)
          if !isBlocked { modelPill }
          if let keptViews, let space = model.content.thread?.space {
            KeptPins(
              views: keptViews.pinned(to: bot.slug, in: space), bot: bot, model: keptViews,
              stage: stage, go: go)
          }
        }
        .padding(.bottom, Space.s)
      }
      // Not `safeAreaBar`: that one belongs to the scroll view, and while the talk scrolls by itself the system drops
      // every touch on it. One tap on Send in four did nothing while the banner came and went.
      .safeAreaInset(edge: .bottom, spacing: 0) {
        VStack(spacing: Space.s) {
          if let line = stage.done { DoneBanner(stage: stage, line: line) }
          if let orders = workspace.textSigning, !isBlocked {
            TextOrderReminder(
              orders: orders, found: textOrders, stage: stage, thread: model.id,
              workspace: workspace)
          }
          if isBlocked {
            Pill("Finish setting up", size: .large, id: "thread.setup") { go(.setUp) }
              .frame(maxWidth: Compat.isPhone ? nil : Size.Mac.computer)
              .padding(.horizontal, Space.composer).padding(.bottom, Compat.isPhone ? 0 : Space.l)
          } else if let talk = model.content.thread, talk.archivedAt != nil {
            putAway(talk)
          } else {
            if let until = model.content.thread?.asleepUntil { sleeps(until) }
            Composer(
              model: model, composer: model.composer, botName: bot.name, bots: bots,
              dropped: $dropped, kept: kept, openThread: openThread
            ) { toEnd() }
          }
        }
        .modifier(
          FindsTextOrders(
            orders: isBlocked ? nil : workspace.textSigning, stage: stage, thread: model.id,
            workspace: workspace, found: $textOrders)
        )
        .background { fade }
      }
      .background(Tint.canvas)
      .dropDestination(for: URL.self) { urls, _ in
        drop(urls.filter(\.isFileURL))
      }
      .onGeometryChange(for: CGFloat.self, of: \.safeAreaInsets.bottom) { kept = $0 }
      .readsModels(
        for: .thread(model.id), workspace, stage, news: model.modelNews, offer: model.latestOffer,
        into: $model.models
      )
      .savesTalk($saving, stage)
      .modifier(PinLayer(model.pin))
      .task { await model.follow() }
      .rereads(workspace, stage, on: workspace.computerNews) {
        guard let all = try? await workspace.computers() else { return }
        computers = all
      }
      .task(id: !isBlocked && workspace.link == .live) {
        model.hasSecondOpinion = false
        guard !isBlocked, workspace.link == .live else { return }
        let supported = await workspace.has(SecondOpinion.route)
        if !Task.isCancelled { model.hasSecondOpinion = supported }
      }
      .staysOpen(workspace, while: model.isAnswering)
      .talks(model, stage, hasField: hasField)
      .task(id: model.lacksEarlier) { await model.bringEarlier() }
      .onChange(of: stage.pendingWish(for: model.id, bot: bot.slug), initial: true) { _, wish in
        guard let wish, stage.wish == wish else { return }
        stage.wish = nil
        model.take(wish)
      }
      .task(id: key) {
        guard let key else { return }
        try? await Task.sleep(for: .seconds(1))
        guard !Task.isCancelled, key == readKey else { return }
        await model.readToTheEnd()
      }
  }

  /// An earlier assistant comes over into the space of this talk. Anything else goes along with the next message.
  private func drop(_ files: [URL]) {
    if workspace.takesAssistants,
      let space = model.content.thread?.space,
      let old = ImportSurface.assistant(in: files)
    {
      stage.surface = ImportSurface.dropped(old, space: space)
    } else {
      dropped = files
    }
  }

  /// Nothing lies over the field, and there is one. Whether the app is in front its sound knows by itself.
  private var hasField: Bool {
    !isBlocked && model.content.thread?.archivedAt == nil
      // On the phone every page of this kind is a sheet over the talk.
      && (desk != nil || stage.surface == nil)
      && ReadingVisibility(stage: stage, desk: desk, phase: .active).showsTalk(model.id)
  }

  /// A talk waiting for its saved row has not been read to the end, even if it still fits in the window.
  private var readKey: ReadKey? {
    guard wanted == nil, isAtEnd,
      ReadingVisibility(stage: stage, desk: desk, phase: scenePhase).showsTalk(model.id)
    else { return nil }
    return ReadKey(seq: model.content.lastSeq)
  }

  /// A visible talk from a snapshot can still be waiting for its first sequence number.
  private struct ReadKey: Equatable {
    let seq: Int?
  }

  private var find: TalkFind? { desk?.find ?? ownFind }

  private var live: LiveText? { workspace.live.byThread[model.id] }

  // MARK: The timeline

  private var timeline: some View {
    ScrollViewReader { scroll in
      // After a lock the first read can precede the snapshot. It cannot say that the saved row is gone.
      let isKnown = model.content.isKnown
      rows(scroll).task(id: isKnown) { if isKnown { await bringBack(scroll) } }
        .task(id: find?.hit) { await show(find?.hit, scroll) }
        .task(id: model.sought) {
          guard let sought = model.sought else { return }
          await show(sought, scroll)
          // Long enough to see which message is meant.
          try? await Task.sleep(for: .seconds(2))
          if !Task.isCancelled { model.endSeeking() }
        }
    }
    // It goes there in a step or two, which nobody has to see.
    .opacity(wanted == nil ? 1 : 0)
    .onDisappear {
      inView.end()
      inView.line.letGo()
    }
  }

  private func rows(_ reader: ScrollViewProxy) -> some View {
    // Match a geometry report to the rows it laid out, even if the store already delivered another page.
    let page = model.page
    return ScrollView {
      LazyVStack(alignment: .leading, spacing: 0) {
        ForEach(model.items) { item in
          TimelineRowView(
            item: item, model: model, bot: bot, stage: stage, live: item.own(live),
            face: face, goOn: goOn
          )
          .background { if (model.sought ?? find?.hit)?.row == item.id { FoundMark() } }
          .told(as: item.id, stays: !item.row.isMoment, page: page, to: inView)
          .padding(.top, item.space)
          .transition(.arriving(reduceMotion))
        }
        // Words without a stored message yet. When it comes, its row takes over.
        if let live, !model.stored.contains(live.id) {
          LiveWords(live: live, bot: bot).padding(.top, space(.bot)).id(live.id)
        }
        LiveSaid(thread: model, space: space(.owner)).id("live said")
        if model.isRunning, !showsSteps, let run = model.content.run, live == nil {
          WorkingLine(bot: bot, run: run).padding(.top, Space.turn).id("working")
            .transition(.opacity)
        }
        if let run = model.content.run, run.isActive {
          FollowLine(run: run, thread: model.content.thread).id("follow")
        }
        ForEach(model.content.asides) { aside in
          AsideLine(
            bot: aside.guest.map(face) ?? bot, isOwn: aside.guest ?? bot.slug == bot.slug,
            isStopping: model.isStopping(aside.id)
          ) { Task { await model.stop(aside) } }
          .padding(.top, Space.turn).transition(.opacity)
        }
        if model.stopWaits {
          EventLine(Text("Stops as soon as there is a connection"))
            .padding(.top, space(.app)).id("stop waits")
            .accessibilityIdentifier("thread.stop_waits")
        }
        if model.hidKey {
          EventLine(Text("What looked like a key was taken out before a bot read it."))
            .padding(.top, space(.app)).id("hid key")
          Pill("Hand the key to my Mac", .pale, id: "thread.key") {
            go(.surface(SignInsSurface.list))
          }
          .frame(maxWidth: .infinity).padding(.top, Space.s)
        }
        if model.goesOn {
          EventLine(
            Text("It goes on with what you asked since then. Tap Stop again to end that too.")
          )
          .padding(.top, space(.app)).id("goes on")
          .accessibilityIdentifier("thread.goes_on")
        }
      }
      .font(Letters.message)
      .padding(.horizontal, Compat.isPhone ? Space.chatSide : Space.xl)
      .padding(.top, Compat.isPhone ? Size.headerFade : Size.Mac.talkTop)
      .padding(.bottom, Space.turn)
      // Over the rows and not among them, so that it moves none.
      .overlay(alignment: .top) { if model.isLoadingOlder { ProgressView().controlSize(.small) } }
      .frame(maxWidth: Size.column + (Compat.isPhone ? Space.xxl : 2 * Space.xl))
      .frame(maxWidth: .infinity)
      .background(alignment: .top) { handle.view }
      .coordinateSpace(.talkRows)
    }
    .scrollPosition($position)
    // On the Mac the system leaves out changes that come in one frame, and with them a step to the end. So this looks again.
    .task(id: follows && !isAtEnd) {
      guard !Compat.isPhone, follows, !isAtEnd else { return }
      if macEnd.isPulledAway() { end.moved(isAtEnd: false) }
      while follows, !isAtEnd {
        try? await Task.sleep(for: .milliseconds(50))
        guard !Task.isCancelled else { return }
        if !macEnd.isGliding { position.scrollTo(edge: .bottom) }
      }
    }
    // What stands over the field can come after the talk has gone to its end, and with large letters it is as high as a
    // row. So once the talk rests, it looks again whether its end can be read.
    .task(id: follows && isCovered && scroll == .idle) {
      guard Compat.isPhone else { return }
      for _ in 0..<5 {
        try? await Task.sleep(for: .milliseconds(400))
        guard !Task.isCancelled, follows, isCovered, scroll == .idle, wanted == nil else { return }
        shift(to: inView.endOffset)
      }
    }
    .onChange(of: Compat.growth) { macEnd.grows() }
    .defaultScrollAnchor(.bottom)
    // A short talk starts at the top.
    .defaultScrollAnchor(.top, for: .alignment)
    // New words push the text up only while the end is in view. Whoever reads further up is left alone.
    .defaultScrollAnchor(follows ? .bottom : .top, for: .sizeChanges)
    .onScrollPhaseChange { old, phase, context in
      scroll = phase
      // From its top, for what stands above the talk can change its height meanwhile.
      let y = context.geometry.contentOffset.y + context.geometry.contentInsets.top
      // On the Mac the keys and the bar at the side move the talk too, and `macEnd` looks after its end.
      if old == .idle, Compat.isPhone { end.starts(at: y, lastEnd: inView.lastEnd) }
      inView.line.isMoved = phase == .interacting || phase == .decelerating
      if phase == .idle, wanted == nil, end.rests(isAtEnd: isAtEnd, at: y) { toEnd() }
      loadOlder(near: context.geometry.contentOffset.y)
    }
    .scrollDismissesKeyboard(.interactively)
    .onScrollGeometryChange(for: Edges.self) { geometry in
      Edges(
        isAtEnd: geometry.visibleRect.maxY >= geometry.contentSize.height - Size.touch,
        room: geometry.containerSize.height - geometry.contentInsets.bottom,
        length: geometry.contentSize.height, y: geometry.contentOffset.y,
        top: geometry.contentInsets.top)
    } action: { old, edges in
      let hasToWait = inView.line.looked(
        page: page, grew: edges.length - old.length, room: edges.room, inset: edges.top,
        isHeld: wanted == nil && seeks == 0 && !follows && scroll != .animating
      ) { inView.inView(room: edges.room) }
      if hasToWait { fetchRow(reader) }
      isAtEnd = edges.isAtEnd
      isCovered = edges.isCovered && !isMoved
      inView.offset = edges.y + edges.top
      inView.endOffset = edges.end + edges.top
      if edges.isAtEnd { inView.lastEnd = inView.offset }
      guard wanted == nil else { return }
      if isMoved || macEnd.isOwnMove(old.y, edges.y, room: edges.room, length: edges.length) {
        end.moved(isAtEnd: edges.isAtEnd)
      } else if follows, old.room != edges.room {
        // The keyboard comes, and the talk goes up together with it.
        end.go()
        withAnimation(Compat.isPhone ? Motion.keyboard : nil) { position.scrollTo(edge: .bottom) }
      } else if follows, old.length != edges.length {
        position.scrollTo(edge: .bottom)
      }
      loadOlder(near: edges.y)
      if let desk {
        inView.settle {
          guard wanted == nil else { return }
          inView.remember(model.id, in: desk, items: model.items, follows: follows)
        }
      }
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
    let room: CGFloat
    let length: CGFloat
    let y: CGFloat
    let top: CGFloat

    /// Where the talk lies when its last row stands right above the field.
    var end: CGFloat { max(length - room, -top) }
    var isCovered: Bool { end - y > 1 }
  }

  /// The lengths have brought the talk close to where it was read. If that was not close enough for the row to be drawn,
  /// it is looked for by its name.
  private func fetchRow(_ reader: ScrollViewProxy) {
    Task {
      for _ in 0..<6 {
        try? await Task.sleep(for: .milliseconds(100))
        guard inView.line.waits else { return }
        if let row = inView.line.missing() { reader.scrollTo(row, anchor: .top) }
      }
      inView.line.letGo()
    }
  }

  /// Keep the current velocity without starting an animated trip of our own.
  private func shift(to y: CGFloat) {
    var transaction = Transaction()
    transaction.disablesAnimations = true
    transaction.scrollPositionUpdatePreservesVelocity = true
    withTransaction(transaction) { position.scrollTo(y: y) }
  }

  private var follows: Bool { end.follows }
  /// The owner moves the talk, or it still runs on from that.
  private var isMoved: Bool {
    scroll == .tracking || scroll == .interacting || scroll == .decelerating
  }

  /// Not under a finger, which holds the rows it touches, and not on a way to somewhere else.
  private func loadOlder(near y: CGFloat) {
    guard y < Size.column, wanted == nil, !follows, scroll == .idle || scroll == .decelerating,
      !inView.line.waits
    else { return }
    Task { await model.loadOlder() }
  }

  /// Puts the row that was read back where it stood. When it is no longer here, or too much was said since, the talk
  /// shows its end.
  private func bringBack(_ scroll: ScrollViewProxy) async {
    guard let wanted, !Task.isCancelled else { return }
    defer { if !Task.isCancelled { self.wanted = nil } }
    guard model.items.contains(where: { $0.id == wanted.row }) else {
      end.moved(isAtEnd: true)
      return position.scrollTo(edge: .bottom)
    }
    scroll.scrollTo(wanted.row, anchor: .top)
    // Rows that were not drawn yet have a guessed height, so one step seldom gets there.
    for _ in 0..<6 {
      try? await Task.sleep(for: .milliseconds(50))
      guard !Task.isCancelled, !isMoved else { return }
      guard let span = inView.spans[wanted.row] else {
        scroll.scrollTo(wanted.row, anchor: .top)
        continue
      }
      let off = span.top - wanted.top
      if abs(off) < 1 { break }
      position.scrollTo(y: inView.offset + off)
    }
    end.moved(isAtEnd: isAtEnd)
  }

  /// Goes to what was found, which may lie further up than what is shown.
  private func show(_ hit: TalkFind.Hit?, _ scroll: ScrollViewProxy) async {
    guard let hit else { return }
    seeks += 1
    defer { seeks -= 1 }
    wanted = nil
    end.moved(isAtEnd: false)
    model.reach(back: hit.back)
    // Rows that were not drawn yet have a guessed height, so one step seldom gets there.
    for _ in 0..<6 {
      if model.items.contains(where: { $0.id == hit.row }) {
        scroll.scrollTo(hit.row, anchor: .center)
      }
      try? await Task.sleep(for: .milliseconds(50))
      guard !Task.isCancelled, !isMoved else { return }
    }
  }

  private func toEnd() {
    end.go()
    macEnd.reachesFor()
    withAnimation(Motion.unless(reduceMotion, Motion.settle)) { position.scrollTo(edge: .bottom) }
  }

  /// A card at the end of the talk names every step already.
  private var showsSteps: Bool {
    guard case .card(let card) = model.items.last?.row, card.state == .open else { return false }
    if case .progress = card.body { return true } else { return false }
  }

  /// Above words that no stored row stands for yet.
  private func space(_ side: Timeline.Side) -> CGFloat {
    model.items.last.map { Timeline.space(after: Timeline.side($0.row), before: side) } ?? 0
  }

  /// The words go out of sight below the field, as they do below the header.
  private var fade: some View {
    LinearGradient(
      colors: [Tint.canvas.opacity(0), Tint.canvas], startPoint: .top, endPoint: .center
    )
    .ignoresSafeArea().allowsHitTesting(false).accessibilityHidden(true)
  }

  private var toTheEnd: some View {
    RoundButton("Go to the end", "chevron.down", id: "thread.to_end", action: toEnd)
      .padding(.bottom, Space.s)
      .transition(.opacity)
  }

  /// A thread that was only just made is on its way here, and it may begin with what was said in another one.
  private var isEmpty: Bool {
    model.isLoaded && model.content.thread != nil && model.items.isEmpty && live == nil
  }

  private var empty: some View {
    Hero(
      bot, state: state, title: Text(verbatim: bot.name),
      line: Text("Write a message to begin."))
  }

  /// Its messages are read and nothing is written, for what came of them would stand where nobody looks.
  private func putAway(_ talk: ThreadRecord) -> some View {
    VStack(spacing: Space.s) {
      Text("You put this talk away.").font(Letters.small).foregroundStyle(Tint.text2)
      Pill("Bring it back", size: .large, id: "thread.bring_back") {
        Task { await stage.move(talk, .bringBack) }
      }
      .disabled(!workspace.link.isLive)
      .frame(maxWidth: Compat.isPhone ? nil : Size.Mac.computer)
    }
    .padding(.horizontal, Space.composer).padding(.bottom, Compat.isPhone ? 0 : Space.l)
  }

  private func sleeps(_ until: Millis) -> some View {
    EventLine(
      Text("\(TalkShelf.sleeps(until: until, now: workspace.now())). It wakes when you write."),
      symbol: "moon.zzz"
    )
    .accessibilityElement(children: .combine).accessibilityIdentifier("thread.asleep")
  }

  /// Also of a bot that is archived, and the words of its slug when it is gone.
  private func face(_ slug: Slug) -> BotFace {
    bots.first { $0.slug == slug }.map(BotFace.init)
      ?? BotFace(slug: slug, name: Words.space(slug))
  }

  // MARK: The header

  /// The computer on which the bot is at work, or that waits to be given back to it.
  private var computer: ComputerInfo? { computers.first { $0.work?.bot == bot.slug } }

  private var header: some View {
    HeaderBar {
      if Compat.isPhone {
        RoundButton("Back", "chevron.left", id: "header.back") { dismiss() }
      }
    } middle: {
      NamePill(bot, state: state, line: task, id: "thread.title", action: openBot)
    } trailing: {
      if let computer, let desk {
        ComputerButton(bot: bot, isOpen: desk.panel?.surface == ComputerSurface.id) {
          desk.togglePanel(ComputerSurface.id, ComputerSurface.parameters(computer.id))
        }
      } else if let computer {
        RoundButton("Its computer", "display", of: bot, id: "thread.computer") {
          stage.pageSurface = ComputerSurface.route(computer.id, thread: model.id)
        }
      }
      Menu {
        Button("New thread", systemImage: "square.and.pencil") { startThread() }
          .disabled(!workspace.link.isLive)
        Button(TaskWords.title(bot.name), systemImage: "list.bullet.rectangle") {
          if let desk, desk.hasScreen(Desk.canDo) {
            desk.showAbilities(of: bot.slug)
          } else {
            Task { await stage.perform(CanDoSurface.open(bot), card: nil) }
          }
        }
        .accessibilityIdentifier("thread.can_do")
        Button("Memory", systemImage: "brain") { go(.memory(bot.slug)) }
          .accessibilityIdentifier("thread.memory")
        if talkGear != nil {
          Button("Talking", systemImage: "mic") { stage.surface = TalkingSurface.route(bot) }
            .accessibilityIdentifier("thread.talking")
        }
        if let talk = model.content.thread {
          Section { TalkMenu(thread: talk, stage: stage) { saving = talk.id } }
        }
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

  private var modelPill: some View {
    let name = PickerWords.short(model.models)
    return Pill(.pale, size: .small, id: "thread.model") {
      let opens = PickerSurface.route(thread: model.id, bot: bot.slug)
      Task { await stage.perform(.open(surface: opens.surface, opens.parameters), card: nil) }
    } words: {
      Text(verbatim: name).exactly()
    }
    .accessibilityLabel(Text("Model: \(name)"))
    .accessibilityHint("Opens the choice of the model")
  }

  /// What the bot works on, while it does. The line of progress names the step.
  private var task: String? {
    guard model.isRunning, model.content.run?.state != .queued else { return nil }
    let title = model.content.thread?.title ?? ""
    return title.isEmpty ? "Working" : title
  }

  private func goOn(from message: MessageId) {
    Task { if let new = await model.goOn(from: message) { openThread(new) } }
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

extension Stage {
  /// A new talk can open before the roster knows its bot. The wish becomes visible when the bot arrives.
  func pendingWish(for thread: ThreadId, bot: Slug) -> Wish? {
    guard let wish, wish.bot == bot, wish.thread == nil || wish.thread == thread else { return nil }
    return wish
  }
}

private struct TimelineRowView: View {
  let item: TimelineItem
  let model: ThreadModel
  let bot: BotFace
  let stage: Stage
  /// The words that come in for this very row. The other rows are not drawn anew for them.
  let live: LiveText?
  let face: (Slug) -> BotFace
  let goOn: (MessageId) -> Void

  var body: some View {
    switch item.row {
    case .moment(let at):
      EventLine(Text(verbatim: Words.stamp(Date(millis: at), now: model.workspace.now())))
        .accessibilityAddTraits(.isHeader)
    case .goesOn:
      if let earlier = model.earlier {
        GoesOnLine(earlier: earlier) { Task { await model.bringEarlier() } }
      }
    case .message(let message):
      if let live {
        LiveWords(live: live, bot: bot)
      } else {
        MessageView(
          message: message, bot: bot, stage: stage, quote: model.composer.quote,
          goOn: model.workspace.link.isLive ? { goOn(message.id) } : nil,
          isEarlier: model.isEarlier(message), guest: message.guest.map(face),
          secondOpinion: askAbout(message))
      }
    case .beside:
      FootLine(Text("Asked beside the work"), id: "message.beside") {}
        .padding(.horizontal, Space.l).frame(maxWidth: .infinity, alignment: .trailing)
    case .asked(_, let words): AskedLine(words: words)
    case .line(_, _, let line): QuietLine(line: line, isOwners: item.isOwners, stage: stage)
    case .ordered(let order):
      OrderedLine(order: order, isOwners: item.isOwners) { model.seek(order) }
    case .answered(_, let answered):
      AnsweredLine(
        answered: answered, opens: PickerSurface.route(thread: model.id, bot: bot.slug),
        stage: stage, thread: model)
    case .links(let message):
      MessageLinks(message: message, stage: stage, now: { model.workspace.now() })
    case .card(let card):
      TalkSide(isOwner: false, isCard: true) {
        ThreadCard(given: card, model: model, bot: bot, stage: stage)
          .frame(maxWidth: Compat.isPhone ? nil : Size.macCard, alignment: .leading)
      }
    case .work(let work): LongWorkRow(work: work, model: model)
    case .pictures(let cards):
      TalkSide(isOwner: false) {
        PictureStrip(files: cards.compactMap(Self.file), stage: stage)
      }
      .modifier(Seen(cards: cards, model: model, stage: stage))
    case .waiting(let item):
      WaitingMessage(
        item: item, stage: stage, outbox: model.workspace.outbox,
        isLive: model.workspace.link.isLive,
        waitsForRestart: model.workspace.news.macBackAt != nil, shares: model.workspace.shares,
        open: { Task { await model.openAgain() } },
        takeBack: { Task { await model.composer.takeBack(item) } })
    case .ended(let run): EventLine(Text(WorkingLine.ending(run)))
    }
  }

  private func askAbout(_ message: MessageRecord) -> (() -> Void)? {
    guard model.hasSecondOpinion, !model.askingOpinion, model.workspace.link == .live,
      SecondOpinion.available(in: model.content, for: message, on: model.workspace.deviceId)
    else { return nil }
    return { Task { await model.askForOpinion(message.id, stage: stage) } }
  }

  private static func file(_ card: CardRecord) -> ShownFile? {
    if case .file(let file) = card.body { ShownFile(file) } else { nil }
  }
}

/// A card in a thread.
private struct ThreadCard: View {
  let given: CardRecord
  let model: ThreadModel
  let bot: BotFace
  let stage: Stage

  var body: some View {
    // Observe the latest card here. A reused row can still hold the open question when its answer arrives.
    let card = model.content.cards.last { $0.id == given.id } ?? given
    VStack(alignment: .leading, spacing: Space.s) {
      TimelineView(.periodic(from: .now, by: 30)) { _ in
        CardFrame(
          card: card, status: model.status(of: card, now: model.workspace.now()), bot: bot,
          stage: stage, labels: model.content.thread?.labels, thisDevice: model.workspace.deviceId)
      }
      .modifier(Seen(cards: [card], model: model, stage: stage))
      CompareAnswers(notice: card, model: model, stage: stage)
    }
  }
}

/// A phone sheet or Mac panel can hide the talk while its own card is still in front.
@MainActor struct ReadingVisibility {
  let stage: Stage
  let desk: Desk?
  let phase: ScenePhase

  private var isActive: Bool {
    phase == .active && desk?.isSigning != true && stage.signing == nil
  }

  func showsTalk(_ thread: ThreadId) -> Bool {
    guard let desk else { return isActive && stage.opened == nil }
    return isActive && desk.spot == .thread(thread) && !desk.isTalkBehind
  }

  func showsCard(_ id: CardId, in thread: ThreadId, isWhole: Bool, isVisible: Bool) -> Bool {
    guard isWhole else { return isVisible && showsTalk(thread) }
    guard isActive else { return false }
    guard let desk else { return stage.opened == nil || stage.opened == id }
    guard desk.isTalkBehind else { return true }
    return desk.panel?.surface == Stage.cardSurface && desk.panel?.parameters["id"] == id
  }
}

/// A card counts as seen after a second on the screen, or when the Mac can be told of it again.
struct Seen: ViewModifier {
  let cards: [CardRecord]
  /// Nil until the talk of a kept view is here.
  let model: ThreadModel?
  let stage: Stage
  /// It has the screen for itself and can be longer than that, so no part of it is asked for.
  var isWhole = false
  @State private var isVisible = false
  @Environment(\.scenePhase) private var scenePhase
  @Environment(Desk.self) private var desk: Desk?

  func body(content: Content) -> some View {
    content
      .onScrollVisibilityChange(threshold: 0.5) { isVisible = $0 }
      .task(id: isInFront ? cards.map(\.id) : nil) {
        guard isInFront, let model else { return }
        try? await Task.sleep(for: .seconds(1))
        for card in cards {
          guard !Task.isCancelled, isInFront else { return }
          await model.saw(card)
        }
      }
  }

  private var isInFront: Bool {
    guard let model, model.workspace.link.isLive, let first = cards.first else { return false }
    return ReadingVisibility(stage: stage, desk: desk, phase: scenePhase)
      .showsCard(first.id, in: model.id, isWhole: isWhole, isVisible: isVisible)
  }
}

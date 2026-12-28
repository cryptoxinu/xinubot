import Look
import SwiftUI
import XinuCards
import XinuCompat
import XinuProtocol
import XinuSync

/// One computer of a bot over the whole page: its picture, what is done there, and the way to take it over.
struct ComputerView: View {
  @State private var model: ComputerModel
  private let workspace: Workspace
  private let stage: Stage
  /// Nil where no talk is beside it: then nothing can be pointed at.
  private let thread: ThreadId?
  @State private var mapper = InputMapper()
  @State private var typed = TypedWords()
  @State private var isCaptured = false
  /// For this one viewing.
  @State private var showsAnyway = false
  @State private var showsSteps = false
  @State private var asks: Asks?
  @State private var isWide = false
  @State private var still: Still?
  @Environment(\.botFaces) private var faces
  @Environment(\.leavesPage) private var leavesPage
  @Environment(Desk.self) private var desk: Desk?
  @Environment(\.colorScheme) private var scheme
  @Environment(\.dismiss) private var dismiss
  @Environment(\.scenePhase) private var scenePhase

  private enum Asks { case stop, force }

  /// What stood there when the owner began to point. The screen may go on below their finger, and this does not.
  private struct Still: Identifiable {
    let pointing: Pointing
    let data: Data
    var id: UUID { pointing.id }
  }

  init(
    _ model: ComputerModel, workspace: Workspace, stage: Stage, thread: ThreadId? = nil
  ) {
    _model = State(initialValue: model)
    self.workspace = workspace
    self.stage = stage
    self.thread = thread
  }

  private var bot: BotFace {
    let slug = model.status?.work?.bot ?? model.info?.work?.bot
    return faces.first { $0.slug == slug }
      ?? BotFace(slug: slug ?? "", name: model.info?.name ?? "Computer")
  }
  private var hasBot: Bool { (model.status?.work ?? model.info?.work) != nil }

  /// It lies in the panel of the Mac's window, beside the talk or over all of it.
  private var isInPanel: Bool { desk?.panel?.surface == ComputerSurface.id }
  private var isBeside: Bool { isInPanel && desk?.isFull == false }
  /// The Mac has a look of its own for it, with its own way out.
  private var isTakenOnMac: Bool { model.isMine && !Compat.isPhone && !isBeside }

  private var isSensitive: Bool { model.picture?.meta.sensitive == true }
  private var isCovered: Bool { isCaptured && (isSensitive || !showsAnyway) }

  var body: some View {
    Group {
      if isBeside {
        beside
      } else if isTakenOnMac {
        TakeOver(bot: bot, close: leave) {
          picture
        } items: {
          items
        } foot: {
          ControlBar(model: model, bot: bot, typed: $typed) { asks = .stop }
        }
      } else if isWide, !model.isMine {
        HStack(spacing: Space.l) {
          stageOfPicture
          panel
        }
        .padding(Space.s)
      } else if model.isMine {
        VStack(spacing: 0) {
          stageOfPicture
          ControlBar(model: model, bot: bot, typed: $typed) { asks = .stop }
        }
      } else {
        VStack(spacing: 0) {
          stageOfPicture.aspectRatio(ratio, contentMode: .fit).layoutPriority(1)
          ScrollView {
            work.padding(.horizontal, Space.xl).padding(.vertical, Space.l)
          }
          .scrollBounceBehavior(.basedOnSize)
          acts.padding(.horizontal, Space.l).padding(.vertical, Space.m)
        }
      }
    }
    .frame(maxWidth: .infinity, maxHeight: .infinity)
    .safeAreaInset(edge: .top, spacing: Space.m) { if !isBeside, !isTakenOnMac { header } }
    .overlay {
      if isBeside { layers.panelShape() } else { layers }
    }
    .background(isBeside ? Color.clear : Tint.camera, ignoresSafeAreaEdges: .all)
    .environment(\.colorScheme, isBeside ? scheme : .dark)
    // The clock of the phone stands on black, too. A window of the Mac keeps its own look around this page.
    .preferredColorScheme(Compat.isPhone ? .dark : nil)
    .onGeometryChange(for: Bool.self) {
      $0.size.width >= Size.panel + Size.macCard
    } action: {
      isWide = $0
    }
    .watchesCapture(isLetIn: showsAnyway && !isSensitive) { isOn in
      isCaptured = isOn
      if !isOn { showsAnyway = false }
    }
    .confirmationDialog(
      question, isPresented: Binding(get: { asks != nil }, set: { if !$0 { asks = nil } }),
      titleVisibility: .visible, presenting: asks
    ) { asked in
      switch asked {
      case .stop: Button("Stop", role: .destructive) { model.stop() }
      case .force: Button("Take over") { takeOver(force: true) }
      }
    }
    .sheet(item: $still) { still in
      PointSheet(still.pointing) { bring(still.data, $0) }
    }
    .onChange(of: model.problem) { _, problem in
      guard let problem else { return }
      model.problem = nil
      stage.problem = problem
    }
    .onChange(of: model.host.computerWay) { model.wayChanged() }
    .onChange(of: scenePhase) { _, phase in model.moved(to: phase) }
    .onChange(of: model.isMine) { _, isMine in
      typed.begin()
      if isInPanel { desk?.fill(isMine) }
    }
    // Whoever watches touches nothing, and the Mac does not close the app under their eyes.
    .staysOpen(workspace, while: model.isLive)
    .onAppear { model.begin() }
    .onDisappear { model.leave() }
    #if DEBUG
      .task(id: model.canTake) {
        guard let desk, desk.takesComputer, model.canTake else { return }
        desk.takesComputer = false
        takeOver()
      }
    #endif
    .accessibilityElement(children: .contain).accessibilityIdentifier("computer")
  }

  @ViewBuilder private var layers: some View {
    if showsSteps { LastSteps(model: model, isCovered: isCovered) { showsSteps = false } }
    if let check = model.check { LookCheckSheet(check: check, bot: bot, model: model) }
  }

  private var question: Text {
    switch asks {
    case .force: Text("Take it from \(model.control?.device ?? "your other device")?")
    default: Text("Stop what \(bot.name) does here?")
    }
  }

  private func takeOver(force: Bool = false, _ scope: OwnerTakeover.Scope = .full) {
    Task { await model.takeOver(from: hasBot ? bot.name : nil, force: force, scope: scope) }
  }

  // MARK: Pointing

  /// Nobody but the owner sees what is typed under a secret, so a still of it is not made either.
  private var canPoint: Bool {
    thread != nil && model.isLive && !model.isMine && !model.isElsewhere && !isSensitive
      && !isCovered && model.picture != nil
  }

  @ViewBuilder private var points: some View {
    if thread != nil, !model.isMine {
      WordButton("Point at something", id: "computer.point") {
        guard let shown = model.picture else { return }
        still = Still(
          pointing: Pointing(
            image: shown.image, size: CGSize(width: shown.meta.width, height: shown.meta.height)),
          data: shown.data)
      }
      .disabled(!canPoint)
    }
  }

  /// Into the field of the talk, where the owner says what they want with it.
  private func bring(_ data: Data, _ place: CGPoint) {
    guard let thread else { return }
    Task {
      do {
        try await ComposerState.of(thread, in: workspace)
          .point(at: place, in: data, of: model.id)
      } catch { stage.problem = Words.problem(error) }
    }
    if !isInPanel { leave() } else if desk?.isFull == true { desk?.fill(false) }
  }

  /// From the whole window it goes back beside the talk, and the owner keeps what they have.
  private func leave() {
    if isInPanel { desk?.closePanel() } else if let leavesPage { leavesPage() } else { dismiss() }
  }

  // MARK: The header

  private var header: some View {
    HeaderBar(isOverPicture: true) {
      RoundButton("Close", "xmark", id: "computer.close", action: leave)
    } middle: {
      NamePill(bot, state: avatar, line: headline, id: "computer.title") {}
        .allowsHitTesting(false).accessibilityRemoveTraits(.isButton).accessibilityHint("")
    } trailing: {
      if model.status?.work != nil || !Compat.isPhone {
        Menu {
          items
        } label: {
          RoundLabel("More", "ellipsis")
        }
        .buttonStyle(.plain).accessibilityIdentifier("computer.menu")
      }
    }
  }

  @ViewBuilder private var items: some View {
    if model.status?.work != nil {
      if model.status?.paused == true {
        Button("Go on", systemImage: "play") { model.goOn() }
      } else {
        Button("Pause", systemImage: "pause") { model.pause() }
      }
    }
    if !Compat.isPhone { Toggle("Show it in recordings of the screen", isOn: $showsAnyway) }
  }

  private var avatar: AvatarState {
    if model.isMine || model.isElsewhere || model.waits || model.status?.paused == true {
      return .waiting
    }
    return model.isAwake ? (hasBot ? .working : .idle) : .asleep
  }

  private var headline: String? {
    if model.isMine { return hasBot ? "Waiting for you" : "You’re in control" }
    if model.isElsewhere || model.waits { return "Waiting for you" }
    if model.status?.paused == true { return "Paused" }
    return model.status?.step ?? model.status?.work?.task ?? (hasBot ? "Working" : nil)
  }

  // MARK: The picture

  private var ratio: CGFloat {
    if let meta = model.picture?.meta { return CGFloat(meta.width) / CGFloat(meta.height) }
    if let size = model.info?.size, size.height > 0 {
      return CGFloat(size.width) / CGFloat(size.height)
    }
    return Self.usual
  }
  private static let usual: CGFloat = 16 / 10

  private var stageOfPicture: some View {
    picture
      .frame(maxWidth: .infinity, maxHeight: .infinity)
      .clipped(to: .field)
      .padding(.horizontal, isWide ? 0 : Space.s)
  }

  private var picture: some View {
    ZStack {
      if let words = instead {
        VStack(spacing: Space.card) {
          HeroWords(title: words.title, line: words.line)
          if model.line == .full || model.line == .gone {
            Pill("Try again", .pale, id: "computer.again") { model.tryAgain() }
          }
          if model.line == .open, model.canWake {
            Pill(id: "computer.wake") {
              Task { await model.wake() }
            } words: {
              if model.isWaking {
                ProgressView()
              } else {
                Text(model.status?.state == .asleep ? "Wake" : "Try again")
              }
            }
            .disabled(model.isWaking)
          }
        }
        .padding(Space.l)
      } else if isCovered {
        CaptureCover(show: isSensitive ? nil : { showsAnyway = true })
      } else if model.picture == nil {
        ProgressView()
      }
      LivePicture(
        model: model, bot: bot, mapper: $mapper, isCovered: isCovered || instead != nil
      ) { typed.begin() }
      .opacity(model.line == .open ? 1 : Fade.silent)
      .allowsHitTesting(instead == nil && !isCovered)
    }
    .overlay(alignment: .top) { note.padding(Space.s) }
  }

  /// What is said where no picture can be.
  private var instead: (title: Text, line: Text?)? {
    switch model.line {
    case .gone: return (Text("This computer is not there any more"), nil)
    case .full:
      return (Text("Three devices look at it already"), Text("Close it on one of them first."))
    case .opening where model.status == nil: return nil
    case .lost where model.picture == nil:
      return (Text("Not connected"), Text("It is tried again by itself."))
    default: break
    }
    if model.isElsewhere {
      return (
        Text(verbatim: ComputerWords.holder(model.control?.device)),
        Text("What happens there is shown nowhere else.")
      )
    }
    switch model.status?.state {
    case .asleep:
      return (
        Text("Asleep"), ComputerWords.refused(model.status?.reason).map { Text(verbatim: $0) }
      )
    case .starting:
      return (
        Text("Starting"), Text(verbatim: ComputerWords.starting(model.status?.startsWithinMs))
      )
    case .unavailable:
      return (Text("Not ready"), Text(verbatim: ComputerWords.why(model.status?.reason)))
    default: return nil
    }
  }

  @ViewBuilder private var note: some View {
    if model.line == .lost, model.picture != nil {
      Banner(Text("Not connected. Trying again."), symbol: "wifi.exclamationmark")
    } else if let check = model.control?.challenge, !model.isMine, !model.isElsewhere {
      Banner(Text("\(check.name) asks if you are a person"), symbol: "person") {
        Pill("Solve it", size: .small, id: "computer.solve") {
          if check.signed { takeOver(.challenge) } else { model.solve(.challenge) }
        }
        .disabled(!model.canTake)
      }
    } else if model.isStills, model.line == .open {
      Banner(Text("Slow connection: a new picture now and then"), symbol: "tortoise")
    }
  }

  // MARK: Below or beside the picture

  private var work: some View {
    WorkPart(model: model, bot: bot) { showsSteps = true }
  }

  private var panel: some View {
    VStack(alignment: .leading, spacing: Space.l) {
      if let info = model.info {
        TileRow(
          "display", title: Text(verbatim: info.name),
          line: model.status?.work?.task.map { Text(verbatim: $0) })
      }
      ScrollView { work }.scrollBounceBehavior(.basedOnSize)
      acts
    }
    .padding(Space.l)
    .frame(width: Size.panel).frame(maxHeight: .infinity, alignment: .top)
    .ground(.panel)
    .accessibilityElement(children: .contain).accessibilityIdentifier("computer.panel")
  }

  /// The panel of the Mac beside the talk, in the look of the app and not on black.
  private var beside: some View {
    SidePanel(
      bot, state: avatar,
      title: hasBot ? Text("\(bot.name)’s computer") : Text(verbatim: bot.name),
      line: headline.map { Text(verbatim: $0) }, expand: { desk?.fill(true) }, close: leave
    ) {
      ScreenPicture { picture }.padding(.top, Space.m)
      Group {
        work
        if model.waits, !model.isElsewhere { goesOn }
      }
      .padding(.horizontal, Space.xs).padding(.top, Corner.menu)
    } foot: {
      if model.isMine {
        if model.isWhole { handBack(.regular) }
      } else {
        if model.waits, !model.isElsewhere { handBack(.regular) }
        take(.regular)
        points
      }
      Spacer(minLength: 0)
      if model.status?.work != nil {
        WordButton("Stop", .danger, id: "computer.stop") { asks = .stop }
          .disabled(model.line != .open)
      }
    }
    .accessibilityElement(children: .contain).accessibilityIdentifier("computer.panel")
  }

  private var goesOn: some View {
    Text("\(bot.name) goes on when you hand this back.").font(Letters.second)
      .foregroundStyle(Tint.text2)
  }

  private func handBack(_ size: PillSize) -> some View {
    Pill(size: size, id: "computer.hand_back") {
      model.handBack()
    } words: {
      if model.isGivingBack { ProgressView() } else { Text("Hand back") }
    }
    .disabled(model.line != .open || model.isGivingBack)
  }

  @ViewBuilder private func take(_ size: PillSize) -> some View {
    if model.host.canApprove {
      Pill(
        "Take over", symbol: "cursorarrow", model.waits ? .pale : .main, size: size,
        id: "computer.take_over"
      ) {
        if model.isElsewhere { asks = .force } else { takeOver() }
      }
      .disabled(!model.canTake)
    } else {
      Pill("Use this page", symbol: "cursorarrow", size: size, id: "computer.use_page") {
        model.solve(.public)
      }
      .disabled(!model.canTake || model.isElsewhere)
    }
  }

  @ViewBuilder private var acts: some View {
    VStack(spacing: Space.ten) {
      if model.waits, !model.isElsewhere {
        goesOn
        handBack(.large)
      }
      HStack(spacing: Space.ten) {
        take(.large)
        if model.status?.work != nil {
          Pill("Stop", .pale, size: .large, id: "computer.stop") { asks = .stop }
            .disabled(model.line != .open)
        }
      }
      points
    }
  }
}

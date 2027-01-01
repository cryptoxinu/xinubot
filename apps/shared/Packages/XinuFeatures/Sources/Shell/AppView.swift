import Look
import SwiftUI
import XinuCards
import XinuCompat
import XinuProtocol
import XinuReminders
import XinuRooms
import XinuSpeech
import XinuStore
import XinuSync
import XinuVerify

/// The whole app, the same for both platforms: paired or not, locked or open, and covered when it is not in front.
public struct AppView: View {
  private let client: Client
  private let scanner: CodeScanner
  private let desk: Desk
  /// The window of a try-out has its own places.
  @State private var deskOfTryOut: Desk
  /// Out of a try-out the owner comes back to the page that led there.
  @State private var wasInTryOut = false
  @Environment(\.meetingDesk) private var meetings
  @Environment(\.wakeDesk) private var wake
  /// From the one who runs the computer of a bot. It waits here until this device knows whether it belongs to a Mac.
  @State private var invitation: Invitation?
  @State private var isNotFree = false
  @Environment(\.takesFile) private var takesFile

  /// `desk` is what the window of the Mac shows, for its menus. `extras` are the screens that only a demo has.
  public init(
    client: Client, scanner: CodeScanner, desk: Desk = Desk(), extras: [Registration] = []
  ) {
    self.client = client
    self.scanner = scanner
    self.desk = desk
    desk.extras = extras
    let other = Desk()
    other.extras = extras
    _deskOfTryOut = State(initialValue: other)
  }

  public var body: some View {
    phase
      .tint(Tint.ink)
      // Someone stands before the cover. Neither a keyboard nor VoiceOver reaches what lies behind it.
      .disabled(client.isHeld).accessibilityHidden(client.isHeld)
      .curtain(isDown: client.isCovered) { Curtain(client: client) }
      .cover(item: pairing) { item in
        PairingScreen(pairing: item.pairing, scanner: scanner) {
          Task { await client.endPairing() }
        } leave: {
          await client.leave(about: $0)
        }
        .tint(Tint.ink).environment(client)
      }
      .cover(item: offering) { item in
        OfferScreen(offering: item.offering) { Task { await client.endOffer() } }.tint(Tint.ink)
      }
      .task { await client.start() }
      .onChange(of: isOpen) {
        guard !isOpen else { return }
        desk.rest()
        wasInTryOut = false
      }
      .onChange(of: client.tryOut != nil) { _, isInTryOut in
        guard isInTryOut else { return deskOfTryOut.forget() }
        desk.rest()
        wasInTryOut = true
      }
      .onChange(of: client.destination) { _, asked in
        if let asked, asked.followedThread == nil, client.tryOut != nil { leaveTryOut() }
      }
      .onChange(of: isUnpaired) {
        guard isUnpaired else { return }
        desk.forget()
        TalkSettings.forget()
        wake?.forget()
        Task { await meetings?.wipe() }
      }
      .onOpenURL { url in
        if let shared = AppLink.opening(file: url) {
          client.destination = shared
        } else if url.isFileURL {
          takesFile?(url)
        } else if let invited = Invitation(url) {
          invitation = invited
          join()
        } else {
          client.destination = AppLink(url) ?? client.destination
        }
      }
      .onChange(of: isSettled) { join() }
      .alert("This \(Compat.deviceWord) has a bot already", isPresented: $isNotFree) {
      } message: {
        Text(
          "It belongs to one computer at a time. To take the invitation, unpair it first, under You, This \(Compat.deviceWord). Then open the invitation again."
        )
      }
  }

  private var isOpen: Bool { if case .open = client.phase { true } else { false } }
  private var isSettled: Bool {
    switch client.phase {
    case .starting, .removing: false
    default: true
    }
  }

  /// It only begins the pairing. Whose computer it is comes on the first page of that, before the camera.
  private func join() {
    guard let invited = invitation, isSettled else { return }
    invitation = nil
    if client.beginPairing(.first, invitation: invited) != .begun { isNotFree = true }
  }

  private var isUnpaired: Bool { if case .unpaired = client.phase { true } else { false } }

  private struct PairingItem: Identifiable {
    let pairing: Pairing
    var id: ObjectIdentifier { ObjectIdentifier(pairing) }
  }

  private var pairing: Binding<PairingItem?> {
    Binding(get: { client.pairing.map(PairingItem.init) }, set: { _ in })
  }

  private struct OfferingItem: Identifiable {
    let offering: Offering
    var id: ObjectIdentifier { ObjectIdentifier(offering) }
  }

  /// Of a Mac that is paired already it lies over the open app. The first one has the window.
  private var offering: Binding<OfferingItem?> {
    Binding(
      get: { isOpen ? client.offering.map(OfferingItem.init) : nil }, set: { _ in })
  }

  private func leaveTryOut() { Task { await client.closeTryOut() } }

  private func activity(over real: Workspace) -> AppLink? {
    guard client.destination?.followedThread != nil, !client.isCovered, real.link != .connecting
    else { return nil }
    return client.destination
  }

  /// The activity may have outlived its talk. Check the real roster before taking the copy off the screen.
  private func follow(_ link: AppLink, from copy: Workspace, to real: Workspace) async {
    guard let thread = link.followedThread else { return }
    for await roster in real.store.observeRoster() {
      guard !Task.isCancelled, client.tryOut === copy, case .open(let current) = client.phase,
        current === real, activity(over: real) == link
      else { return }
      if real.link.isLive && !roster.isRead { continue }
      guard
        roster.threads.contains(where: { $0.id == thread })
          || roster.away.contains(where: { $0.id == thread })
      else {
        client.destination = nil
        return
      }
      // Leave the destination for the real workspace to resolve the exact run and card.
      return await client.closeTryOut()
    }
  }

  /// The iPhone scans a code. A Mac shows one.
  private func pair() {
    if Compat.isPhone {
      client.beginPairing(.first)
    } else {
      client.beginOffer(name: Compat.deviceName)
    }
  }

  @ViewBuilder private var phase: some View {
    switch client.phase {
    case .starting, .removing: Cover()
    case .unpaired:
      // The whole window of the Mac is free for its code.
      if let offering = client.offering {
        OfferScreen(offering: offering) { Task { await client.endOffer() } }
      } else {
        WelcomeScreen(wasRevoked: client.wasRevoked, start: pair)
      }
    case .locked:
      LockScreen(
        hasPin: client.lock.isOn && client.lock.known?.hasPin == true
          && client.lock.known?.pinRests == false,
        hasCode: client.lock.isOn
      ) {
        Task { await client.unlock() }
      } byCode: {
        Task { await client.unlock(byCode: true) }
      } byPin: {
        await client.unlock(pin: $0)
      }
    case .open(let workspace):
      if workspace.awaitsNotice {
        NoticeGate(workspace: workspace) { await client.leave(about: $0) }
          .id(ObjectIdentifier(workspace))
      } else if let tryOut = client.tryOut {
        let asked = activity(over: workspace)
        VStack(spacing: 0) {
          TryOutBand(leave: leaveTryOut)
          WorkspaceView(workspace: tryOut, scanner: scanner, desk: deskOfTryOut)
        }
        .background(Tint.canvas)
        .environment(client).environment(tryOut.secrets).environment(\.isTryOut, true)
        .environment(\.tryOutKind, TryOutKind(client.tryOutStatus))
        .environment(\.runFollower, nil)
        .task(id: asked) {
          if let asked { await follow(asked, from: tryOut, to: workspace) }
        }
        .id(ObjectIdentifier(tryOut))
      } else {
        WorkspaceView(
          workspace: workspace, scanner: scanner, desk: desk,
          start: wasInTryOut && client.destination == nil ? .update : nil
        )
        .environment(client).environment(workspace.secrets)
        .id(ObjectIdentifier(workspace))
      }
    case .broken:
      Steps {
        Hero(
          .app, state: .asleep, title: Text("Xinu Bot cannot open its data"),
          line: Text(
            "Close the app and open it again. If this stays, pair this \(Compat.deviceWord) again.")
        )
      } buttons: {
        Unpair(id: "broken.wipe") { await client.leave(about: $0) }
      }
    case .notRemoved:
      Steps {
        Hero(
          .app, state: .waiting, title: Text("Some of the old data is still here"),
          line: Text(
            "Everything from the last pairing has to go before this \(Compat.deviceWord) can be paired again. If this stays, restart the \(Compat.deviceWord) and open the app once more."
          ))
      } buttons: {
        Pill("Try again", size: .large, id: "rest.remove") {
          Task { await client.wipe() }
        }
      }
      .accessibilityElement(children: .contain).accessibilityIdentifier("rest")
    }
  }
}

/// What the app switcher sees.
struct Cover: View {
  var body: some View {
    Avatar(.app, state: .asleep, size: Size.Avatar.page)
      .frame(maxWidth: .infinity, maxHeight: .infinity)
      .background(Tint.canvas.ignoresSafeArea())
      .accessibilityLabel("Xinu Bot")
      .accessibilityIdentifier("cover")
  }
}

/// What lies over the app. During a call the owner can come back to it, and has to be asked before it goes away.
private struct Curtain: View {
  let client: Client

  var body: some View {
    if client.asksOnCover {
      HeldScreen(hasCode: client.lock.isOn) {
        Task { await client.unlock() }
      } byCode: {
        Task { await client.unlock(byCode: true) }
      } hangUp: {
        await client.endHeldCall()
      }
    } else {
      Cover()
    }
  }
}

/// A call goes on behind a locked app. It says nothing of whom it is with, or about what.
struct HeldScreen: View {
  var hasCode = false
  let unlock: () -> Void
  var byCode: () -> Void = {}
  let hangUp: @MainActor () async -> Void
  @State private var isHangingUp = false

  var body: some View {
    Steps {
      Hero(.app, state: .asleep, title: Text("Locked"), line: Text("You are still on a call."))
    } buttons: {
      Pill("Unlock", symbol: Compat.isPhone ? "faceid" : nil, size: .large, id: "held.unlock") {
        unlock()
      }
      Pill(
        isHangingUp ? "Hanging up" : "Hang up", symbol: "phone.down", .danger, size: .large,
        id: "held.hang_up"
      ) {
        isHangingUp = true
        Task {
          await hangUp()
          isHangingUp = false
        }
      }
      .disabled(isHangingUp)
      if hasCode {
        WordButton(
          Compat.isPhone ? "Use the code of this iPhone" : "Use the password of this Mac", .ink,
          id: "held.code", action: byCode
        )
        .frame(minHeight: Size.touch)
      }
    }
    .tint(Tint.ink)
    .background(Tint.canvas.ignoresSafeArea())
    .accessibilityElement(children: .contain).accessibilityIdentifier("held")
  }
}

struct LockScreen: View {
  /// Without a lock both are false, and the page has its one button.
  var hasPin = false
  var hasCode = false
  let unlock: () -> Void
  var byCode: () -> Void = {}
  var byPin: @MainActor (String) async -> PinTry = { _ in .failed }
  @State private var question: PinQuestion?

  var body: some View {
    Steps {
      Hero(.app, state: .asleep, title: Text("Locked"))
    } buttons: {
      Pill("Unlock", symbol: Compat.isPhone ? "faceid" : nil, size: .large, id: "lock.unlock") {
        unlock()
      }
      if hasPin {
        WordButton("Use your PIN", .ink, id: "lock.pin", action: ask).frame(minHeight: Size.touch)
      }
      if hasCode {
        WordButton(
          Compat.isPhone ? "Use the code of this iPhone" : "Use the password of this Mac", .ink,
          id: "lock.code", action: byCode
        )
        .frame(minHeight: Size.touch)
      }
    }
    .asksForPin($question)
    .accessibilityElement(children: .contain).accessibilityIdentifier("lock")
  }

  private func ask() {
    question = PinQuestion(check: byPin) { _, _ in question = nil }
  }
}

extension View {
  func asksForPin(_ question: Binding<PinQuestion?>) -> some View {
    self.sheet(item: question) { PinSheet(question: $0).sheetLook() }
  }
}

extension AppLink {
  fileprivate var followedThread: ThreadId? {
    switch self {
    case .run(_, let thread), .activityThread(let thread): thread
    default: nil
    }
  }
}

/// The open app, and the layer above it for sheets and questions.
struct WorkspaceView: View {
  let workspace: Workspace
  private let scanner: CodeScanner
  @State private(set) var stage: Stage
  @State private var roster: RosterModel
  @State private var noticeFaces = NoticeFaces()
  @State private var rooms: RoomsModel
  @State private var kept: KeptViewsModel
  private let desk: Desk
  @State private var jump: Place?
  @Environment(Client.self) private var client
  @Environment(\.avatarsHoldStill) private var holdsStill

  /// `start`: where it opens, unless a notice or an address leads elsewhere.
  init(
    workspace: Workspace, scanner: CodeScanner, desk: Desk, start: Place? = nil
  ) {
    self.workspace = workspace
    self.scanner = scanner
    self.desk = desk
    let stage = desk.sharedStage(for: workspace)
    _stage = State(initialValue: stage)
    _kept = State(initialValue: KeptViewsModel(stage: stage))
    _roster = State(initialValue: RosterModel(workspace: workspace))
    _rooms = State(initialValue: RoomsModel(host: workspace))
    _jump = State(initialValue: start)
  }

  var body: some View {
    Group {
      if Compat.isPhone {
        PhoneShell(
          workspace: workspace, stage: stage, roster: roster, rooms: rooms, jump: $jump)
      } else {
        MacShell(
          workspace: workspace, stage: stage, roster: roster, rooms: rooms, desk: desk,
          jump: $jump)
      }
    }
    .task { await roster.follow() }
    .task(id: NoticeFaces.selection(roster)) { await noticeFaces.update(roster) }
    .task { await rooms.follow() }
    .task { await kept.follow() }
    .modifier(HoldsReminders(workspace))
    .modifier(SignsOrdered(workspace: workspace, stage: stage))
    .modifier(OpensToTalk(workspace: workspace, stage: stage, roster: roster, jump: $jump))
    .task(id: workspace.link.isLive) { await PutBackSurface.openIfUnread(stage) }
    .task(id: workspace.link.isLive) {
      // Whose computer it is. One that says nothing of it is from before this question.
      if workspace.link.isLive, !workspace.isTryOut { _ = try? await workspace.installation() }
    }
    .rereads(workspace, stage, on: workspace.news.health) {
      await roster.setUp.read(from: workspace)
    }
    .rereads(workspace, stage, on: workspace.news.today) { await roster.today.load() }
    .onChange(of: destination, initial: true) { follow(destination) }
    .modifier(HouseLayer(rooms: rooms, scanner: scanner, stage: stage))
    .modifier(PointLayer())
    .modifier(StageLayer(stage: stage, workspace: workspace, roster: roster))
    .modifier(KeptViewNaming(model: kept))
    .modifier(BroughtLayer(workspace: workspace))
    .environment(rooms)
    .environment(kept)
    .modifier(ShowLayer(workspace: workspace))
    .environment(\.codeScanner, scanner)
    .environment(\.fileStage, stage)
    .environment(
      \.avatarPictures,
      AvatarPictures(isLive: workspace.link.isLive) { [workspace, noticeFaces, roster] digest in
        guard let image = try? await BotPicture.image(digest, in: workspace) else { return nil }
        await noticeFaces.loaded(image, digest: digest, in: roster)
        return image
      }
    )
    .environment(\.avatarsHoldStill, holdsStill || Self.isAtRest(workspace, roster))
  }

  /// While nobody touches the app, or nobody can see it, and no bot does anything, none of them breathes: that would draw
  /// it anew thirty times a second, all day in a window that stands open (rule 30 of L35).
  static func isAtRest(_ workspace: Workspace, _ roster: RosterModel) -> Bool {
    !workspace.isInSight || !workspace.isAttended && !roster.isAtWork
  }

  /// After unlock the first roster can still be empty, or from before the phone caught up. Keep the tap in the
  /// usual place until then, so a newer address can replace it and no lookup outlives this workspace.
  private var destination: AppLink? {
    guard client.destination?.followedThread != nil else { return client.destination }
    guard !workspace.isTryOut, !client.isCovered, case .open(let current) = client.phase,
      current === workspace, roster.isLoaded, workspace.link != .connecting,
      !workspace.link.isLive || roster.isKnown
    else { return nil }
    return client.destination
  }

  /// A notice was tapped, or an address of the app. It opens something and does nothing else. What a sheet asks at that
  /// moment is not answered by it, and goes.
  private func follow(_ link: AppLink?) {
    // They are of the real bots, and the app leaves the try-out for them.
    guard let link, !workspace.isTryOut else { return }
    client.destination = nil
    if let thread = link.followedThread, roster.threads[thread] == nil { return }
    stage.endSigning()
    stage.surface = nil
    stage.open(nil)
    (rooms.opened, rooms.showsConnected, rooms.isAdding) = (nil, false, false)
    rooms.arranging.isOpen = false
    rooms.showsHome = false
    switch link {
    case .thread(let id): jump = .thread(id)
    case .card(let id, let thread):
      jump = .thread(thread)
      stage.open(id, in: thread)
    case .run(_, let thread), .activityThread(let thread):
      jump = .thread(thread)
      if case .run(let run, _) = link, let card = roster.waitingApproval(for: run, in: thread) {
        stage.open(card, in: thread)
      } else if desk.panel?.surface == Stage.cardSurface {
        desk.fill(false)
        desk.closePanel()
      }
    case .device, .phone: jump = .device
    case .mac: jump = .mac
    case .rooms: jump = .rooms
    case .part(let id):
      jump = .rooms
      rooms.open(id)
    case .computer(let id): jump = .surface(ComputerSurface.route(id))
    case .call(let id): jump = .surface(CallSurface.route(id))
    case .sharedBot(let source): jump = .addShared(source)
    }
  }
}

/// A thing of the house that is held, a device that is added, and what is connected.
struct HouseLayer: ViewModifier {
  @Bindable var rooms: RoomsModel
  let scanner: CodeScanner
  let stage: Stage
  @Environment(Client.self) private var client: Client?

  private struct Held: Identifiable { let id: PartId }
  private struct Adding: Identifiable { let id = 0 }

  func body(content: Content) -> some View {
    content
      .sheet(item: held) { RoomsPartSheet(model: rooms, id: $0.id).sheetLook() }
      .sheet(isPresented: $rooms.showsConnected) { RoomsConnected(model: rooms).sheetLook() }
      .sheet(isPresented: Bindable(rooms.arranging).isOpen) {
        RoomsArrange(model: rooms).sheetLook()
      }
      .sheet(isPresented: $rooms.showsHome) {
        if let home = client?.home { RoomsHome(desk: home, houses: rooms.elsewhere).sheetLook() }
      }
      .cover(item: adding) { _ in
        RoomsAdd(rooms: rooms, camera: Compat.isPhone ? scanner.view : nil) {
          rooms.isAdding = false
        }
        .tint(Tint.ink)
      }
      .onAppear {
        rooms.signs = { [stage] body in
          Task { await stage.perform(.sign(.owner(body)), card: nil) }
        }
      }
  }

  private var held: Binding<Held?> {
    Binding(
      // The window of the Mac shows it under its tile. On the phone it makes room for a signature and comes back after it.
      get: { Compat.isPhone && stage.signing == nil ? rooms.opened.map(Held.init) : nil },
      set: { rooms.opened = $0?.id })
  }

  private var adding: Binding<Adding?> {
    Binding(get: { rooms.isAdding ? Adding() : nil }, set: { rooms.isAdding = $0 != nil })
  }
}

/// The signing sheet, a full card, another lane's screen, the question before a link, and one sentence about a failure.
struct StageLayer: ViewModifier {
  @Bindable var stage: Stage
  let workspace: Workspace
  let roster: RosterModel
  @Environment(RoomsModel.self) private var rooms: RoomsModel?

  func body(content: Content) -> some View {
    content
      .sheet(item: opened) { item in
        NavigationStack {
          OpenedCard(
            id: item.id, thread: stage.openedThread, stage: stage, workspace: workspace,
            roster: roster
          ) {
            stage.open(nil)
          }
          .opensUnderTile(rooms)
          .inlineTitle()
          .toolbar {
            ToolbarItem(placement: .confirmationAction) {
              Button("Done") { stage.open(nil) }.accessibilityIdentifier("card.done")
            }
          }
        }
        .sheetLook()
      }
      .sheet(item: surface) { route in
        stage.screen(route, isSheet: true).environment(\.botFaces, roster.faces).sheetLook()
      }
      .sheet(item: $stage.link) { prompt in
        LinkQuestion(url: prompt.url) {
          stage.link = nil
          Task { _ = await workspace.browse(prompt.url) }
        } close: {
          stage.link = nil
        }
        .sheetLook()
      }
      .alert("Xinu Bot", isPresented: hasProblem, presenting: stage.problem) { _ in
        Button("OK") {}
      } message: { problem in
        Text(problem)
      }
      // The window of the Mac draws the sheet itself, in the place of its composer.
      .sheet(item: Compat.isPhone ? signing : .constant(nil)) { item in
        SigningSheet(
          item, stage: stage, workspace: workspace, bots: roster.faces, close: stage.endSigning
        )
        .sheetLook()
      }
  }

  private struct OpenedItem: Identifiable { let id: CardId }

  private var opened: Binding<OpenedItem?> {
    Binding(
      // The window of the Mac has it beside the talk.
      get: {
        Compat.isPhone && stage.signing == nil ? stage.opened.map(OpenedItem.init) : nil
      },
      set: { stage.open($0?.id) })
  }

  private var signing: Binding<SigningItem?> {
    Binding(get: { stage.signing }, set: { if $0 == nil { stage.endSigning() } })
  }

  /// It comes back when the owner has signed or put the signature away, and on the phone when they have closed the card
  /// that lies over it: of two sheets at once the system shows only the first. A screen that has its place in the
  /// window of the Mac is no sheet, not even for a moment.
  private var surface: Binding<SurfaceRoute?> {
    Binding(
      get: {
        guard stage.signing == nil, !Compat.isPhone || stage.opened == nil else { return nil }
        return stage.surface.flatMap {
          let hasPlace = !Compat.isPhone && stage.catalog.place(of: $0.surface) != .sheet
          return hasPlace ? nil : $0
        }
      },
      set: { stage.surface = $0 })
  }

  private var hasProblem: Binding<Bool> {
    Binding(get: { stage.problem != nil }, set: { if !$0 { stage.problem = nil } })
  }
}

/// The shell keeps the picture that was chosen, even while the live screen changes under it.
struct PointRequest: Identifiable {
  let picture: Pointing
  let done: @MainActor (CGPoint) -> Void
  var id: UUID { picture.id }
}

extension EnvironmentValues {
  @Entry var showPoint: (@MainActor (PointRequest) -> Void)?
}

private struct PointLayer: ViewModifier {
  @State private var request: PointRequest?

  func body(content: Content) -> some View {
    content
      .environment(\.showPoint, { request = $0 })
      .sheet(item: $request) { item in
        PointSheet(item.picture) { item.done($0) }
      }
  }
}

extension EnvironmentValues {
  /// Shows what came from another password manager, for the owner to choose from.
  @Entry var bringOver: (@MainActor (BroughtList) -> Void)?
}

/// One sheet for what the app Passwords hands over and for what a file of another manager holds.
struct BroughtLayer: ViewModifier {
  let workspace: Workspace
  @State private var list: BroughtList?

  func body(content: Content) -> some View {
    content
      .modifier(BringsPasswords(workspace: workspace) { list = $0 })
      .environment(\.bringOver, { list = $0 })
      .sheet(item: $list) { its in BringOverSheet(list: its) { list = nil }.sheetLook() }
  }
}

/// The question goes away with the composer that asked it. Closing the sheet sends nothing.
struct PhotoWarningLayer: ViewModifier {
  @Bindable var model: ThreadModel
  let send: (PhotoWarning) -> Void

  func body(content: Content) -> some View {
    content.sheet(item: $model.photoWarning) { warning in
      PhotoWarningSheet(newThread: warning.newThread) {
        send(warning)
      } cancel: {
        model.photoWarning = nil
      }
      .sheetLook()
    }
  }
}

/// The question before a link opens, and before that the warning when its address can pass for another one.
struct LinkQuestion: View {
  let url: URL
  let open: () -> Void
  let close: () -> Void
  @State private var hasInsisted = false

  var body: some View {
    if !hasInsisted, let site = StrangeAddress(url.host() ?? "") {
      LookAlikeSheet([site], close: close) { hasInsisted = true }
    } else {
      LinkSheet(url, open: open, close: close)
    }
  }
}

/// A card on its own, kept up to date while it is open.
struct OpenedCard: View {
  enum Place { case sheet, page, panel }

  let id: CardId
  /// Where a link says that it is. Its older events are read when the card is not here.
  var thread: ThreadId?
  let stage: Stage
  let workspace: Workspace
  let roster: RosterModel
  var place = Place.sheet
  /// The kept view that is opened. Its card can be shown before the talk of it is here, and when that never comes.
  var known: KeptView?
  let close: () -> Void
  @State private var model: ThreadModel?
  @State private var search = Search.on
  /// Each look for the card, the first one too.
  @State private var looks = 0

  private enum Search { case on, waiting, gone, notYet }

  var body: some View {
    Group {
      if place == .panel {
        CardPanelFrame(
          bot: bot, kind: card.map { Words.kind($0.kind) }
        ) {
          if let card, let whole {
            whole.modifier(Seen(cards: [card], model: model, stage: stage, isWhole: true))
          } else {
            noCard
          }
        } foot: {
          if case .view(let shown)? = card?.body {
            KeptViewFoot(id: shown.viewId, bot: bot, stage: stage)
          } else if let card, let model {
            CompareAnswers(notice: card, model: model, stage: stage)
          }
        }
      } else if let card, let whole {
        CardScreen(whole, kind: Words.kind(card.kind), isPage: place == .page, close: close) {
          menu
        }
        .modifier(Seen(cards: [card], model: model, stage: stage, isWhole: true))
        .saysDone(stage)
        .safeAreaInset(edge: .bottom, spacing: 0) {
          if let model, let button = CompareAnswers(notice: card, model: model, stage: stage) {
            button.padding(.bottom, Space.m)
          }
        }
      } else {
        noCard
      }
    }
    .environment(
      \.openURL,
      OpenURLAction { url in
        if place == .sheet { close() }
        stage.follow(url)
        return .handled
      }
    )
    .task(id: looks) {
      // A successful POST can beat its event. Reading older history cannot find that event.
      if let thread, stage.takeOpinion(id, in: thread) {
        search = .waiting
        model = ThreadModel(thread, workspace: workspace, card: id)
        return
      }
      if model != nil {
        guard search == .notYet else { return }
        // A retry may bring back missed events. Keep listening even if history has none.
        search = .waiting
        _ = await workspace.find(id, in: thread)
        if !Task.isCancelled, card == nil { search = .notYet }
        return
      }
      search = .on
      switch await workspace.find(id, in: thread) {
      case .here(let card):
        model = ThreadModel(card.threadId, workspace: workspace, card: id)
      case .gone: search = .gone
      case .notYet: search = .notYet
      }
    }
    .task(id: model?.id) { [model] in
      guard let model else { return }
      if search == .waiting { await model.followContent() } else { await model.follow() }
    }
    .onChange(of: card?.id) { _, found in
      if found == id { search = .on }
    }
    .onChange(of: workspace.link.isLive) { _, isLive in
      if isLive, search == .notYet { looks += 1 }
    }
  }

  private var card: CardRecord? {
    guard let model else { return known?.card }
    return model.content.cards.first { $0.id == id && $0.threadId == model.id } ?? known?.card
  }

  private var bot: BotFace {
    known.map { roster.face(of: $0) } ?? roster.face(of: card?.threadId ?? thread ?? "")
  }

  private var whole: CardFrame? {
    guard let card else { return nil }
    let status =
      model?.status(of: card, now: workspace.now())
      ?? CardStatus(
        state: card.state, link: workspace.link, canApprove: workspace.canApprove,
        now: workspace.now())
    return CardFrame(
      card: card, status: status, bot: bot, stage: stage, labels: model?.content.thread?.labels,
      thisDevice: workspace.deviceId, fullScreen: true)
  }

  @ViewBuilder private var menu: some View {
    if case .view(let shown)? = card?.body {
      KeptViewButton(id: shown.viewId, bot: bot, stage: stage, close: close)
    }
  }

  private var missingReason: Text {
    if model != nil {
      return Text("The request may still go ahead. The notice will appear here when it arrives.")
    }
    return workspace.link.isLive
      ? Text("It may be further back in its talk.")
      : Text("Your Mac cannot be reached. This item shows up when it is back.")
  }

  @ViewBuilder private var noCard: some View {
    if search == .waiting {
      Text("Waiting for the second opinion notice…")
        .font(Letters.message).foregroundStyle(Tint.text2)
        .accessibilityIdentifier("secondOpinion.waiting")
        .task {
          try? await Task.sleep(for: Workspace.findLimit)
          if !Task.isCancelled, search == .waiting, card == nil { search = .notYet }
        }
    } else if search == .gone || (search == .on && model?.isLoaded == true) {
      VStack {
        Hero(
          .app, state: .idle, title: Text("This item is no longer here"),
          line: Text("It was answered, or it ran out."))
      }
      .frame(maxHeight: .infinity).accessibilityIdentifier("card.gone")
    } else if search == .notYet {
      VStack(spacing: Space.l) {
        Hero(
          .app, state: .idle, title: Text("Not found yet"),
          line: missingReason)
        Pill("Look again", id: "card.look_again") { looks += 1 }
      }
      .frame(maxHeight: .infinity)
    } else {
      ProgressView().frame(maxWidth: .infinity)
    }
  }
}

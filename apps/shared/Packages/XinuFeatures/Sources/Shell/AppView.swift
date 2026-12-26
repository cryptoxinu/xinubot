import Look
import SwiftUI
import XinuCards
import XinuCompat
import XinuProtocol
import XinuReminders
import XinuRooms
import XinuSync

/// The whole app, the same for both platforms: paired or not, locked or open, and covered when it is not in front.
public struct AppView: View {
  private let client: Client
  private let scanner: CodeScanner
  private let desk: Desk
  private let extras: [Registration]
  /// The window of a try-out has its own places.
  @State private var deskOfTryOut = Desk()
  /// Out of a try-out the owner comes back to the page that led there.
  @State private var wasInTryOut = false

  /// `desk` is what the window of the Mac shows, for its menus. `extras` are the screens that only a demo has.
  public init(
    client: Client, scanner: CodeScanner, desk: Desk = Desk(), extras: [Registration] = []
  ) {
    self.client = client
    self.scanner = scanner
    self.desk = desk
    self.extras = extras
  }

  public var body: some View {
    phase
      .tint(Tint.ink)
      .curtain(isDown: client.isCovered) { Cover() }
      .cover(item: pairing) { item in
        PairingScreen(pairing: item.pairing, scanner: scanner) {
          Task { await client.endPairing() }
        } leave: {
          await client.leave(about: $0)
        }
        .tint(Tint.ink)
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
        // What a notice or an address leads to is of the real bots.
        if asked != nil, client.tryOut != nil { leaveTryOut() }
      }
      .onChange(of: isUnpaired) { if isUnpaired { desk.forget() } }
      .onOpenURL { url in client.destination = AppLink(url) ?? client.destination }
  }

  private var isOpen: Bool { if case .open = client.phase { true } else { false } }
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
    case .locked: LockScreen { Task { await client.unlock() } }
    case .open(let workspace):
      if let tryOut = client.tryOut {
        VStack(spacing: 0) {
          TryOutBand(leave: leaveTryOut)
          WorkspaceView(workspace: tryOut, scanner: scanner, desk: deskOfTryOut, extras: extras)
        }
        .background(Tint.canvas)
        .environment(client).environment(\.isTryOut, true)
        .id(ObjectIdentifier(tryOut))
      } else {
        WorkspaceView(
          workspace: workspace, scanner: scanner, desk: desk, extras: extras,
          start: wasInTryOut ? .update : nil
        )
        .environment(client)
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

struct LockScreen: View {
  let unlock: () -> Void

  var body: some View {
    Steps {
      Hero(.app, state: .asleep, title: Text("Locked"))
    } buttons: {
      Pill("Unlock", symbol: Compat.isPhone ? "faceid" : nil, size: .large, id: "lock.unlock") {
        unlock()
      }
    }
    .accessibilityElement(children: .contain).accessibilityIdentifier("lock")
  }
}

/// The open app, and the layer above it for sheets and questions.
struct WorkspaceView: View {
  let workspace: Workspace
  private let scanner: CodeScanner
  @State private var stage: Stage
  @State private var roster: RosterModel
  @State private var rooms: RoomsModel
  private let desk: Desk
  @State private var jump: Place?
  @Environment(Client.self) private var client

  /// `start`: where it opens, unless a notice or an address leads elsewhere.
  init(
    workspace: Workspace, scanner: CodeScanner, desk: Desk, extras: [Registration],
    start: Place? = nil
  ) {
    self.workspace = workspace
    self.scanner = scanner
    self.desk = desk
    let catalog = Catalog(registrations + extras)
    catalog.check()
    _stage = State(initialValue: Stage(host: workspace, catalog: catalog))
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
    .task { await rooms.follow() }
    .modifier(HoldsReminders(workspace))
    .task(id: workspace.link.isLive) { await PutBackSurface.openIfUnread(stage) }
    .rereads(workspace, stage, on: workspace.news.health) {
      await roster.setUp.read(from: workspace)
    }
    .onChange(of: client.destination, initial: true) { follow(client.destination) }
    .modifier(HouseLayer(rooms: rooms, scanner: scanner))
    .modifier(StageLayer(stage: stage, workspace: workspace, roster: roster))
    .environment(rooms)
    .environment(\.codeScanner, scanner)
  }

  /// A notice was tapped, or an address of the app. It opens something and does nothing else. What a sheet asks at that
  /// moment is not answered by it, and goes.
  private func follow(_ link: AppLink?) {
    // They are of the real bots, and the app leaves the try-out for them.
    guard let link, !workspace.isTryOut else { return }
    client.destination = nil
    stage.endSigning()
    stage.surface = nil
    stage.open(nil)
    (rooms.opened, rooms.showsConnected, rooms.isAdding) = (nil, false, false)
    switch link {
    case .thread(let id): jump = .thread(id)
    case .card(let id, let thread):
      jump = .thread(thread)
      stage.open(id, in: thread)
    case .device, .phone: jump = .device
    case .mac: jump = .mac
    }
  }
}

/// A thing of the house that is held, a device that is added, and what is connected.
struct HouseLayer: ViewModifier {
  @Bindable var rooms: RoomsModel
  let scanner: CodeScanner

  private struct Held: Identifiable { let id: PartId }
  private struct Adding: Identifiable { let id = 0 }

  func body(content: Content) -> some View {
    content
      .sheet(item: held) { RoomsPartSheet(model: rooms, id: $0.id).sheetLook() }
      .sheet(isPresented: $rooms.showsConnected) { RoomsConnected(model: rooms).sheetLook() }
      .cover(item: adding) { _ in
        RoomsAdd(rooms: rooms, camera: Compat.isPhone ? scanner.view : nil) {
          rooms.isAdding = false
        }
        .tint(Tint.ink)
      }
  }

  private var held: Binding<Held?> {
    Binding(
      // The window of the Mac shows it under its tile.
      get: { Compat.isPhone ? rooms.opened.map(Held.init) : nil },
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
        stage.screen(route, isSheet: true).sheetLook()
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
  let close: () -> Void
  @State private var model: ThreadModel?
  @State private var search = Search.on
  /// Each look for the card, the first one too.
  @State private var looks = 0

  private enum Search { case on, gone, notYet }

  var body: some View {
    Group {
      if place == .panel {
        CardPanelFrame(
          bot: roster.face(of: card?.threadId ?? thread ?? ""),
          kind: card.map { Words.kind($0.kind) }
        ) {
          if let model, let card, let whole {
            whole.modifier(Seen(cards: [card], model: model, isWhole: true))
          } else {
            noCard
          }
        }
      } else if let model, let card, let whole {
        CardScreen(whole, kind: Words.kind(card.kind), isPage: place == .page, close: close)
          .modifier(Seen(cards: [card], model: model, isWhole: true))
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
      search = .on
      switch await workspace.find(id, in: thread) {
      case .here(let card):
        let model = ThreadModel(card.threadId, workspace: workspace, card: id)
        self.model = model
        await model.follow()
      case .gone: search = .gone
      case .notYet: search = .notYet
      }
    }
    .onChange(of: workspace.link.isLive) { _, isLive in
      if isLive, search == .notYet { looks += 1 }
    }
  }

  private var card: CardRecord? { model?.content.cards.first { $0.id == id } }

  private var whole: CardFrame? {
    guard let model, let card else { return nil }
    return CardFrame(
      card: card, status: model.status(of: card, now: workspace.now()),
      bot: roster.face(of: card.threadId), stage: stage, labels: model.content.thread?.labels,
      thisDevice: workspace.deviceId, fullScreen: true)
  }

  @ViewBuilder private var noCard: some View {
    if search == .gone || model?.isLoaded == true {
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
          line: workspace.link.isLive
            ? Text("It may be further back in its talk.")
            : Text("Your Mac cannot be reached. This item shows up when it is back."))
        Pill("Look again", id: "card.look_again") { looks += 1 }
      }
      .frame(maxHeight: .infinity)
    } else {
      ProgressView().frame(maxWidth: .infinity)
    }
  }
}

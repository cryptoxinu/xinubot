import Look
import SwiftUI
import XinuCards
import XinuCompat
import XinuProtocol
import XinuRooms
import XinuSync

/// The whole app, the same for both platforms: paired or not, locked or open, and covered when it is not in front.
public struct AppView: View {
  private let client: Client
  private let scanner: CodeScanner
  private let desk: Desk
  private let extras: [Registration]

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
        } remove: {
          Task { await client.wipe() }
        }
        .tint(Tint.ink)
      }
      .task { await client.start() }
  }

  private struct PairingItem: Identifiable {
    let pairing: Pairing
    var id: ObjectIdentifier { ObjectIdentifier(pairing) }
  }

  private var pairing: Binding<PairingItem?> {
    Binding(get: { client.pairing.map(PairingItem.init) }, set: { _ in })
  }

  @ViewBuilder private var phase: some View {
    switch client.phase {
    case .starting, .removing: Cover()
    case .unpaired:
      WelcomeScreen(wasRevoked: client.wasRevoked) { client.beginPairing(.first) }
    case .locked: LockScreen { Task { await client.unlock() } }
    case .open(let workspace):
      WorkspaceView(workspace: workspace, scanner: scanner, desk: desk, extras: extras)
        .environment(client)
        .id(ObjectIdentifier(workspace))
    case .broken:
      Steps {
        Hero(
          .app, state: .asleep, title: Text("Xinu Bot cannot open its data"),
          line: Text(
            "Close the app and open it again. If this stays, pair this \(Compat.deviceWord) again.")
        )
      } buttons: {
        Unpair(id: "broken.wipe") { Task { await client.wipe() } }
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

  init(workspace: Workspace, scanner: CodeScanner, desk: Desk, extras: [Registration]) {
    self.workspace = workspace
    self.scanner = scanner
    self.desk = desk
    let catalog = Catalog(registrations + extras)
    catalog.check()
    _stage = State(initialValue: Stage(host: workspace, catalog: catalog))
    _roster = State(initialValue: RosterModel(workspace: workspace))
    _rooms = State(initialValue: RoomsModel(host: workspace))
  }

  var body: some View {
    Group {
      if Compat.isPhone {
        PhoneShell(workspace: workspace, stage: stage, roster: roster, rooms: rooms)
      } else {
        MacShell(
          workspace: workspace, stage: stage, roster: roster, rooms: rooms, desk: desk)
      }
    }
    .task { await roster.follow() }
    .task { await rooms.follow() }
    .task { await stage.listen(to: workspace.notices) }
    .modifier(HouseLayer(rooms: rooms, scanner: scanner))
    .modifier(StageLayer(stage: stage, workspace: workspace, roster: roster))
    .environment(rooms)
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
      get: { rooms.opensOnPage ? nil : rooms.opened.map(Held.init) },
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

  func body(content: Content) -> some View {
    content
      .sheet(item: opened) { item in
        OpenedCard(id: item.id, stage: stage, workspace: workspace, roster: roster).sheetLook()
      }
      .sheet(item: surface) { route in
        stage.catalog.screen(route, stage).sheetLook()
      }
      .sheet(item: $stage.link) { prompt in
        LinkSheet(prompt.url) {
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
      get: { stage.signing == nil ? stage.opened.map(OpenedItem.init) : nil },
      set: { stage.opened = $0?.id })
  }

  private var signing: Binding<SigningItem?> {
    Binding(get: { stage.signing }, set: { if $0 == nil { stage.endSigning() } })
  }

  /// It comes back when the owner has signed or put the signature away. A screen that has its place in the window of the
  /// Mac is no sheet, not even for a moment.
  private var surface: Binding<SurfaceRoute?> {
    Binding(
      get: {
        guard stage.signing == nil else { return nil }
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

/// A card on its own, kept up to date while it is open.
struct OpenedCard: View {
  let id: CardId
  let stage: Stage
  let workspace: Workspace
  let roster: RosterModel
  @State private var model: ThreadModel?
  @State private var isGone = false

  var body: some View {
    NavigationStack {
      Group {
        if let model, let card = model.content.cards.first(where: { $0.id == id }) {
          CardScreen(
            CardFrame(
              card: card, status: model.status(of: card, now: workspace.now()),
              bot: roster.face(of: card.threadId), stage: stage,
              labels: model.content.thread?.labels, thisDevice: workspace.deviceId,
              fullScreen: true),
            title: Words.kind(card.kind))
        } else if isGone {
          ContentUnavailableView("This item is no longer here", systemImage: "tray")
        } else {
          ProgressView()
        }
      }
      .inlineTitle()
      .toolbar {
        ToolbarItem(placement: .confirmationAction) {
          Button("Done") { stage.opened = nil }.accessibilityIdentifier("card.done")
        }
      }
    }
    .environment(
      \.openURL,
      OpenURLAction { url in
        stage.opened = nil
        stage.follow(url)
        return .handled
      }
    )
    .task {
      guard let card = try? await workspace.store.card(id) else {
        isGone = true
        return
      }
      let model = ThreadModel(card.threadId, workspace: workspace)
      self.model = model
      await model.follow()
    }
  }
}

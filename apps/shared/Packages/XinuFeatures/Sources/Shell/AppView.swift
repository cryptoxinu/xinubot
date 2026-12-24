import SwiftUI
import XinuCards
import XinuCompat
import XinuProtocol
import XinuSync

/// The whole app, the same for both platforms: paired or not, locked or open, and covered when it is not in front.
public struct AppView: View {
  private let client: Client
  private let scanner: CodeScanner

  public init(client: Client, scanner: CodeScanner) {
    self.client = client
    self.scanner = scanner
  }

  public var body: some View {
    phase
      .tint(Tint.accent)
      .curtain(isDown: client.isCovered) { Cover() }
      .cover(item: pairing) { item in
        PairingScreen(pairing: item.pairing, scanner: scanner) {
          Task { await client.endPairing() }
        } remove: {
          Task { await client.wipe() }
        }
        .tint(Tint.accent)
      }
      .task {
        ViewerCopy.removeAll()
        await client.start()
      }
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
      WorkspaceView(workspace: workspace).environment(client)
        .id(ObjectIdentifier(workspace))
    case .broken:
      Steps {
        Text("Xinu Bot cannot open its data").font(.title2.bold())
        Text(
          "Close the app and open it again. If this stays, pair this \(Compat.deviceWord) again."
        )
        .foregroundStyle(Tint.quiet)
      } buttons: {
        SecondButton("Remove everything from this \(Compat.deviceWord)", id: "broken.wipe") {
          Task { await client.wipe() }
        }
      }
    case .notRemoved:
      Steps {
        Image(systemName: "externaldrive.badge.exclamationmark").font(.largeTitle).imageScale(
          .large
        )
        .foregroundStyle(Tint.warn).accessibilityHidden(true)
        Text("Some of the old data is still here").font(.title2.bold())
          .accessibilityAddTraits(.isHeader)
        Text(
          "Everything from the last pairing has to go before this \(Compat.deviceWord) can be paired again. If this stays, restart the \(Compat.deviceWord) and open the app once more."
        )
        .foregroundStyle(Tint.quiet)
      } buttons: {
        MainButton("Try again", id: "rest.remove") { Task { await client.wipe() } }
      }
      .accessibilityElement(children: .contain).accessibilityIdentifier("rest")
    }
  }
}

/// What the app switcher sees.
struct Cover: View {
  var body: some View {
    Face(.app, size: Size.faceLarge).frame(maxWidth: .infinity, maxHeight: .infinity)
      .background(Compat.canvas.ignoresSafeArea())
      .accessibilityLabel("Xinu Bot")
      .accessibilityIdentifier("cover")
  }
}

struct LockScreen: View {
  let unlock: () -> Void

  var body: some View {
    Steps {
      Face(.app, size: Size.faceLarge)
      Text("Locked").font(.title2.bold()).accessibilityAddTraits(.isHeader)
    } buttons: {
      MainButton("Unlock", id: "lock.unlock", action: unlock)
    }
    .accessibilityElement(children: .contain).accessibilityIdentifier("lock")
  }
}

/// Roster and thread side by side where there is room, and the layer above them for sheets and questions.
struct WorkspaceView: View {
  let workspace: Workspace
  @Environment(Client.self) private var client: Client?
  @State private var stage: Stage
  @State private var roster: RosterModel
  @State private var opened: ThreadId?

  init(workspace: Workspace) {
    self.workspace = workspace
    let catalog = Catalog(registrations)
    catalog.check()
    _stage = State(initialValue: Stage(host: workspace, catalog: catalog))
    _roster = State(initialValue: RosterModel(workspace: workspace))
  }

  var body: some View {
    NavigationSplitView {
      RosterScreen(model: roster, stage: stage, opened: $opened)
        .safeAreaInset(edge: .bottom) { if !workspace.canApprove { keyNotice } }
        .navigationDestination(item: $opened) { thread in
          ThreadScreen(
            thread, bot: roster.face(of: thread), threads: roster.siblings(of: thread),
            stage: stage, workspace: workspace
          ) { opened = $0 }
          .id(thread)
        }
    } detail: {
      ContentUnavailableView("Choose a bot", systemImage: "bubble.left.and.text.bubble.right")
    }
    .task { await roster.follow() }
    .modifier(StageLayer(stage: stage, workspace: workspace, roster: roster))
  }

  /// The enrolled face changed, so the approval key is dead (rule 25).
  private var keyNotice: some View {
    HStack(spacing: Space.m) {
      VStack(alignment: .leading, spacing: Space.hair) {
        Text("This \(Compat.deviceWord) cannot approve").font(.subheadline.weight(.semibold))
        Text("You can still read, write and deny. Pair again to approve.")
          .font(.footnote).foregroundStyle(Tint.quiet)
      }
      .frame(maxWidth: .infinity, alignment: .leading)
      Button("Pair again") { client?.beginPairing(.newKeys) }
        .font(.footnote.weight(.semibold)).buttonStyle(.bordered).buttonBorderShape(.capsule)
        .accessibilityIdentifier("key.pair_again")
    }
    .padding(Space.l)
    .glassEffect(.regular, in: .rect(cornerRadius: Corner.card))
    .padding(Space.l)
    .accessibilityElement(children: .contain)
    .accessibilityIdentifier("key.notice")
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
        OpenedCard(id: item.id, stage: stage, workspace: workspace, roster: roster)
      }
      .sheet(item: $stage.surface) { route in
        stage.catalog.screen(route, stage)
      }
      .sheet(item: $stage.link) { prompt in
        LinkSheet(prompt.url) {
          stage.link = nil
          Task { _ = await workspace.browse(prompt.url) }
        } close: {
          stage.link = nil
        }
      }
      .alert("Xinu Bot", isPresented: hasProblem, presenting: stage.problem) { _ in
        Button("OK") {}
      } message: { problem in
        Text(problem)
      }
      .cover(item: signing) { item in
        SigningSheet(
          item, stage: stage, workspace: workspace, bots: roster.faces, close: stage.endSigning)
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
    .tint(Tint.accent)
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

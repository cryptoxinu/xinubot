import Look
import SwiftUI
import XinuCards
import XinuCompat
import XinuProtocol
import XinuRooms
import XinuSync

/// Where the owner can go from the list of bots.
public enum Place: Hashable, Sendable {
  case thread(ThreadId)
  case bot(Slug)
  /// Who it is, its texts and its model, for the owner to change.
  case botEdit(Slug)
  /// A page that a bot made.
  case card(CardId)
  /// A view that the owner keeps.
  case view(ViewId)
  case inbox
  /// The day on one screen, what made no sound, and what was done without asking.
  case today
  case heldBack
  case activity
  /// The owner's devices at home.
  case rooms
  case you
  case mandates
  case mac
  case connection
  case ownRelay
  /// What the owner's phone tells their own Mac of itself.
  case fromPhone
  /// Whether this phone may say roughly where it is.
  case nearMe
  case device
  /// A further Mac that helps, and what it may do.
  case helper(DeviceId)
  case vault
  case vaultItem(ItemId)
  case vaultAdd
  /// What every bot may do without asking, or one of them.
  case access(Slug?)
  /// Every rule of the owner's, or those of one bot; the one that asked; and a new permission.
  case rules(Slug?)
  case rule(RuleAsk)
  case allow(Slug?)
  /// What was decided and done, as the Mac wrote it down.
  case log
  /// How the bots write in the owner's name, one voice, and who hears which.
  case voices
  case voice(Slug)
  case audiences
  /// A text of the owner's, and what changed below a path.
  case file(String)
  case history(String)
  /// Everything that holds only once the owner said yes.
  case suggestions
  /// What was written in talks that a backup did not have.
  case leftOver
  case setUp
  case limits
  case models
  /// Standing permissions, changes of the rules that wait for a signature, and a folder to share.
  case waiting
  case folder
  /// What was written for a Mac before this one.
  case kept
  /// What all bots know, or one of them.
  case memory(Slug?)
  /// How the owner decides, in one space.
  case ways(Slug)
  /// Whom the bots know in a space, and one of them.
  case people(Slug)
  case person(EntityId, in: Slug)
  /// The library of a bot, or a space when opened from You.
  case library(Slug?)
  /// The way to a new bot.
  case newBot
  /// A bot for somebody else, and one that somebody else shared, with what it came in.
  case shareBot(Slug)
  case addShared(SharedBotSource?)
  case update
  /// All of one space in a file for the owner.
  case export
  /// A page of another lane, by its line in `Registrations.swift`.
  case surface(SurfaceRoute)
}

extension [Place] {
  /// Another thread takes the place of the page that asked for it, so that "back" always leads to the bots. The Mac may
  /// answer late: when the owner has left that page by then, they stay where they are.
  mutating func replace(_ asking: Place, with new: Place) {
    if last == asking { self[count - 1] = new }
  }

  /// A page closes itself, once, and never another one.
  mutating func leave(_ page: Place) {
    if last == page { removeLast() }
  }
}

/// The phone: one page at a time. The bars of the system are hidden; every page brings its own header.
struct PhoneShell: View {
  let workspace: Workspace
  let stage: Stage
  let roster: RosterModel
  let rooms: RoomsModel
  /// Where a link leads. The way back from there is to the bots.
  @Binding var jump: Place?
  @State private var path: [Place] = []
  @State private var showsYou = false
  @State private var hasOffered = false
  #if DEBUG
    @Environment(\.opensAtStart) private var opensAtStart
    @Environment(\.scenePhase) private var scenePhase
  #endif

  var body: some View {
    NavigationStack(path: $path) {
      RosterScreen(model: roster, rooms: rooms, stage: stage) { go($0) }
        .withoutBars()
        .navigationDestination(for: Place.self) { place in
          PlaceView(
            place: place, workspace: workspace, stage: stage, roster: roster, rooms: rooms
          ) {
            go($0)
          } replace: {
            path.replace(place, with: $0)
          } back: {
            path.leave(place)
          }
          .withoutBars()
        }
    }
    .onChange(of: stage.talk) { _, talk in
      guard let talk else { return }
      stage.talk = nil
      if path.last != .thread(talk) { go(.thread(talk)) }
    }
    .onChange(of: stage.page) { _, card in
      guard let card else { return }
      stage.page = nil
      go(.card(card))
    }
    .onChange(of: stage.pageView) { _, view in
      guard let view else { return }
      stage.pageView = nil
      if path.last != .view(view) { go(.view(view)) }
    }
    .onChange(of: stage.pageSurface) { _, route in
      guard let route else { return }
      stage.pageSurface = nil
      stage.open(nil)
      showsYou = false
      if route.surface == Stage.folderSurface {
        go(.folder)
        return
      }
      if path.last != .surface(route) { go(.surface(route)) }
    }
    .onChange(of: stage.rule) { _, rule in
      guard let rule else { return }
      stage.rule = nil
      // What it was asked from lies over the page: a card on a sheet, or "You".
      stage.open(nil)
      showsYou = false
      go(.rule(rule))
    }
    .sheet(isPresented: $showsYou) {
      YouPage(workspace: workspace, roster: roster) {
        showsYou = false
        go($0)
      }
      .presentationDetents([.large]).sheetLook()
    }
    .onChange(of: jump, initial: true) {
      guard let place = jump else { return }
      jump = nil
      showsYou = false
      path = [place]
    }
    .onChange(of: roster.setUp.isUnfinished, initial: true) { openSetUp() }
    #if DEBUG
      // Without any talk the count stays as it was before the list came.
      .task(id: roster.isLoaded ? roster.threads.count : -1) {
        if let place = asked { go(place) }
      }
      // Asked for like an owner can: only when the app is in front. The system may lose a sheet that comes earlier.
      .task(id: SignsAtStart(threads: roster.threads.count, isInFront: scenePhase == .active)) {
        if scenePhase == .active { await signAtStart() }
      }
    #endif
  }

  /// After the pairing, and at each opening until a bot answered once. It never takes the place of another page.
  private func openSetUp() {
    guard roster.setUp.isUnfinished, !hasOffered, path.isEmpty, !showsYou else { return }
    hasOffered = true
    path = [.setUp]
  }

  private func go(_ place: Place) {
    if place == .you { showsYou = true } else { path.append(place) }
  }

  #if DEBUG
    /// "sign.<slug>" opens the talk of the bot and the signing sheet of what waits there. "card.<slug>" opens that card
    /// whole, as its notice does.
    private func signAtStart() async {
      if opensAtStart == "sign.rules" {
        return await stage.perform(.sign(.owner(Samples.rules)), card: nil)
      }
      if let slug = opensAtStart, slug.hasPrefix("card."), stage.opened == nil, stage.surface == nil
      {
        guard let card = roster.entry(String(slug.dropFirst(5)))?.needs.first else { return }
        return stage.open(card.id, in: card.threadId)
      }
      if let surface = opensAtStart, stage.catalog.hasSurface(surface) {
        stage.surface = SurfaceRoute(surface: surface)
      }
      guard let slug = opensAtStart.flatMap(Self.signs), roster.isLoaded,
        let card = roster.entry(slug)?.needs.first,
        let action = stage.catalog.actions(card, CardStatus()).first(where: { $0.id == "review" })
      else { return }
      await stage.perform(action.effect, card: card)
    }

    private struct SignsAtStart: Equatable {
      let threads: Int
      let isInFront: Bool
    }

    private static func signs(_ name: String) -> Slug? {
      let parts = name.split(separator: ".").map(String.init)
      return parts.count > 1 && parts[0] == "sign" ? parts[1] : nil
    }

    private var asked: Place? {
      guard roster.isLoaded, path.isEmpty, let asked = opensAtStart else { return nil }
      let name = Self.signs(asked) ?? asked
      switch name {
      case "inbox": return .inbox
      case "today": return .today
      case "held_back": return .heldBack
      case "activity": return .activity
      case "rooms": return .rooms
      case "you": return showsYou ? nil : .you
      case "mandates": return .mandates
      case "mac": return .mac
      case "connection": return .connection
      case "relay": return .ownRelay
      case "from_phone": return .fromPhone
      case "near_me": return .nearMe
      case "device": return .device
      case "vault", VaultOpeners.id, VaultTurnOn.id, VaultPhoto.id, VaultSent.id,
        VaultUnseenSheet.id, VaultCopy.id, VaultItemSheet.id, VaultItemSurface.id:
        return .vault
      case "vault.add": return .vaultAdd
      case _ where name.hasPrefix("vault."): return .vaultItem(String(name.dropFirst(6)))
      case "access": return .access(nil)
      case _ where name.hasPrefix("access."): return .access(String(name.dropFirst(7)))
      case "rules": return .rules(nil)
      case _ where name.hasPrefix("rules."): return .rules(String(name.dropFirst(6)))
      case _ where name.hasPrefix("rule."):
        return RuleAsk(["rule": String(name.dropFirst(5))]).map(Place.rule)
      case "allow": return .allow(nil)
      case "log": return .log
      case "memory": return .memory(nil)
      case _ where name.hasPrefix("memory."): return .memory(String(name.dropFirst(7)))
      case "ways": return .ways("personal")
      case "people": return .people("personal")
      case "library": return .library(nil)
      case _ where name.hasPrefix("library."): return .library(String(name.dropFirst(8)))
      case "suggestions": return .suggestions
      case "voices": return .voices
      case _ where name.hasPrefix("voice."): return .voice(String(name.dropFirst(6)))
      case "audiences": return .audiences
      case _ where name.hasPrefix("file."): return .file(String(name.dropFirst(5)))
      case _ where name.hasPrefix("history."): return .history(String(name.dropFirst(8)))
      case _ where name.hasPrefix("meeting."):
        return .surface(MeetingSurface.route(String(name.dropFirst(8))))
      case "setup": return .setUp
      case "limits": return .limits
      case "models": return .models
      case "waiting": return .waiting
      case "folder": return .folder
      case "kept": return .kept
      case "new_bot": return .newBot
      case "shared_bot": return .addShared(nil)
      case _ where name.hasPrefix("share."): return .shareBot(String(name.dropFirst(6)))
      case "update": return .update
      case "export": return .export
      case _ where stage.catalog.hasSurface(name): return .surface(SurfaceRoute(surface: name))
      case _ where name.hasPrefix("edit."): return .botEdit(String(name.dropFirst(5)))
      case _ where name.hasPrefix("bot."): return .bot(String(name.dropFirst(4)))
      case _ where name.hasPrefix("thread."): return .thread(String(name.dropFirst(7)))
      default: return roster.entry(name)?.toOpen.map { .thread($0.id) }
      }
    }
  #endif
}

#if DEBUG
  extension EnvironmentValues {
    /// Where a picture for the design starts: a bot's slug, "bot.<slug>", "edit.<slug>", "thread.<id>", "new_bot",
    /// "shared_bot", "share.<slug>", "inbox", "rooms",
    /// "today", "held_back", "activity", "you", "mandates", "mac", "log", "connection",
    /// "relay", "from_phone", "near_me", "device", "vault",
    /// "vault.<item>", "vault.add", "vault.openers", "vault.turn_on", "vault.copy", "setup", "limits", "models", "waiting", "folder",
    /// "kept", "export", "access", "access.<slug>", "rules", "rules.<slug>", "rule.<id of a rule>", "allow", "memory",
    /// "memory.<slug>", "ways", "people", "library", "library.<slug>", "suggestions", "voices", "voice.<slug>", "audiences",
    /// "file.<path>", "history.<path>", "meeting.<id>", the name
    /// of a surface, or "sign.<slug>" and "sign.<slug>.always" for the signing sheet. "sign.rules" is that of a change
    /// of the rules, and "card.<slug>" the first card that waits there, whole.
    @Entry public var opensAtStart: String?
  }
#endif

/// A thing that a screen can do, for the environment.
struct Act {
  private let work: @MainActor () -> Void
  init(_ work: @escaping @MainActor () -> Void) { self.work = work }
  @MainActor func callAsFunction() { work() }
}

/// What a page that is registered cannot know by itself.
extension EnvironmentValues {
  /// Back to where the owner was. A window of the Mac has nothing to dismiss.
  @Entry var leavesPage: Act?
  /// The owner's bots, for a screen that names them.
  @Entry var botFaces: [BotFace] = []
}

/// The editor must be gone before the app can open a talk or present a signed decision.
struct IdeaEditor: ViewModifier {
  struct Picked: Identifiable { let id: Slug }
  @Binding var picked: Picked?
  let model: IdeasModel
  let face: BotFace

  func body(content: Content) -> some View {
    content.sheet(item: $picked) {
      Task { await model.goOn() }
    } content: { item in
      IdeaSheet(model: model, id: item.id, face: face) { picked = nil }
        .sheetLook().interactiveDismissDisabled(model.isBusy)
    }
  }
}

/// Keep the correction with the page that opened it, even when another space is selected later.
struct WayEditor: ViewModifier {
  struct Picked: Identifiable {
    let way: WayRow
    var id: String { way.key }
  }
  @Binding var picked: Picked?
  let model: WaysModel
  @Binding var opened: String?

  func body(content: Content) -> some View {
    content.sheet(item: $picked) { item in
      WaySheet(way: item.way) {
        try await model.correct(item.way, to: $0)
        opened = nil
      }
      .sheetLook()
    }
  }
}

/// The page of a place.
struct PlaceView: View {
  @Environment(Desk.self) private var desk: Desk?
  @Environment(Client.self) private var client: Client?
  @Environment(\.isTryOut) private var isTryOut
  let place: Place
  let workspace: Workspace
  let stage: Stage
  let roster: RosterModel
  let rooms: RoomsModel
  let go: (Place) -> Void
  let replace: (Place) -> Void
  let back: () -> Void

  var body: some View { page.realOnly(place.isRealOnly) }

  @ViewBuilder private var page: some View {
    switch place {
    case .thread(let id):
      ThreadScreen(
        id, bot: roster.face(of: id), state: roster.state(of: id),
        threads: roster.siblings(of: id), bots: roster.bots, stage: stage, workspace: workspace,
        isBlocked: roster.setUp.isBlocked, openThread: { replace(.thread($0)) }, go: go
      ) {
        if let bot = roster.threads[id]?.thread.bot { go(.bot(bot)) }
      }
      .id(id)
    case .card(let id):
      OpenedCard(
        id: id, stage: stage, workspace: workspace, roster: roster, place: .page, close: back
      )
      .id(id)
    case .view(let id):
      KeptViewPage(id: id, workspace: workspace, stage: stage, roster: roster, close: back).id(id)
    case .inbox: InboxScreen(model: roster, stage: stage, go: go)
    case .today: TodayPage(roster: roster, stage: stage, go: go)
    case .heldBack: HeldBackPage(roster: roster, stage: stage, go: go)
    case .activity: DoneForYouPage(roster: roster, stage: stage, go: go)
    case .rooms:
      let keeper = roster.keeper
      // In a try-out the phone goes on telling the real house.
      RoomsPage(model: rooms, bot: keeper?.face.name, home: isTryOut ? nil : client?.home) {
        guard let keeper else { return }
        Task {
          do { go(.thread(try await roster.talk(with: keeper))) } catch {
            stage.problem = Words.problem(error)
          }
        }
      }
    case .bot(let bot): BotPage(bot: bot, model: roster, stage: stage, go: go)
    case .botEdit(let bot): BotEditPage(bot, workspace: workspace, stage: stage, go: go).id(bot)
    case .you: YouPage(workspace: workspace, roster: roster, go: go)
    case .mandates: MandatesScreen(stage: stage, bots: roster.faces)
    case .leftOver: LeftOverPage(workspace: workspace, roster: roster, stage: stage, go: go)
    case .mac: MacPage(workspace: workspace, roster: roster, stage: stage, go: go)
    case .connection: ConnectionPage(workspace: workspace, stage: stage, go: go)
    case .ownRelay: OwnRelayPage(workspace: workspace, stage: stage)
    case .fromPhone: FromPhonePage(workspace: workspace, stage: stage)
    case .nearMe: NearMePage(workspace: workspace, stage: stage)
    case .device: DevicePage(workspace: workspace, stage: stage, roster: roster, go: go)
    case .helper(let id):
      HelperPage(id, workspace: workspace, stage: stage, roster: roster, close: back).id(id)
    case .vault: VaultPlaceView(workspace: workspace, roster: roster, stage: stage, go: go)
    case .vaultItem(let id):
      if Compat.isPhone {
        VaultItemPage(id: id, workspace: workspace, bots: roster.faces) { back() }.id(id)
      } else {
        VaultPlaceView(workspace: workspace, roster: roster, stage: stage, opened: id, go: go)
      }
    case .vaultAdd:
      VaultAdd(workspace: workspace) {
        replace($0.map(Place.vaultItem) ?? .vault)
      } review: {
        stage.surface = SurfaceRoute(surface: VaultUnseenSheet.id)
      }
    case .setUp: SetUpPage(workspace: workspace, roster: roster, stage: stage, go: go)
    case .limits: LimitsPage(workspace: workspace, roster: roster, stage: stage)
    case .models: ModelsPage(workspace: workspace, roster: roster, stage: stage, go: go)
    case .waiting:
      WaitingRulePage(workspace: workspace, bots: roster.faces, stage: stage, go: go)
    case .folder: FolderPage(workspace: workspace, stage: stage)
    case .kept: KeptPage(workspace: workspace, stage: stage)
    case .memory(let bot):
      MemoryPage(workspace: workspace, roster: roster, stage: stage, bot: bot, go: go).id(bot)
    case .ways(let space):
      WaysPage(workspace: workspace, roster: roster, stage: stage, space: space, go: go).id(space)
    case .people(let space):
      PeoplePage(workspace: workspace, roster: roster, stage: stage, space: space, go: go)
        .id(space)
    case .person(let id, in: let space):
      PersonPage(id, in: space, workspace: workspace, stage: stage, go: go).id(id)
    case .library(let bot):
      LibraryPage(
        workspace: workspace, roster: roster, stage: stage, bot: bot, selection: desk?.library,
        go: go
      )
      .id(bot).id(ObjectIdentifier(workspace))
    case .newBot:
      NewBotPage(workspace: workspace, roster: roster, stage: stage, open: replace, go: go)
    case .shareBot(let bot): ShareBotPage(bot: bot, workspace: workspace, stage: stage).id(bot)
    case .addShared(let source):
      SharedBotPage(source, workspace: workspace, stage: stage, open: replace).id(source)
    case .access(let bot): AccessPage(bot: bot, roster: roster, stage: stage, go: go).id(bot)
    case .rules(let bot): RulesPage(bot: bot, roster: roster, stage: stage, go: go).id(bot)
    case .rule(.limit(let limit, let run, let now)):
      LimitsPage(
        workspace: workspace, roster: roster, stage: stage, first: limit,
        task: run.map { LimitsPage.OfTask(run: $0, now: now ?? 0) })
    case .rule(let rule): RulePage(rule, roster: roster, stage: stage, go: go).id(rule)
    case .log: LogPage(workspace: workspace, roster: roster, stage: stage)
    case .allow(let bot): NewAllowancePage(bot: bot, roster: roster, stage: stage)
    case .suggestions: SuggestionsPage(roster: roster, stage: stage, go: go)
    case .voices: VoicesPage(workspace: workspace, roster: roster, stage: stage, go: go)
    case .voice(let voice):
      VoicePage(voice, workspace: workspace, roster: roster, stage: stage, go: go).id(voice)
    case .audiences: AudiencesPage(workspace: workspace, stage: stage, go: go)
    case .file(let path):
      FilePage(path, workspace: workspace, stage: stage, roster: roster, go: go).id(path)
    case .history(let path):
      HistoryPage(path: path, workspace: workspace, roster: roster, stage: stage, go: go).id(path)
    case .update: UpdateScreen(stage: stage)
    case .export: ExportPage(workspace: workspace, roster: roster, stage: stage)
    case .surface(let route):
      stage.catalog.screen(route, stage)
        .environment(\.leavesPage, Act { back() }).environment(\.botFaces, roster.faces)
        .id(route)
    }
  }
}

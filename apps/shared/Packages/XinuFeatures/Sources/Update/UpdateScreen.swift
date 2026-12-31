import Look
import Observation
import SwiftUI
import XinuCards
import XinuCompat
import XinuProtocol
import XinuStore
import XinuSync

/// The page about the version at the Mac: what is there, how it goes, and the way back.
enum UpdateSurface: Surface {
  static let id = "update"
  /// `Desk` shows it as the page that it is there.
  static let place = SurfacePlace.middle
  static func screen(_ parameters: [String: String], _ context: SurfaceContext) -> some View {
    UpdateScreen(stage: context.stage, isSheet: true)
  }
}

@MainActor @Observable
final class UpdateModel {
  private(set) var status: UpdateStatus?
  private(set) var features: [FeatureState] = []
  private var tryStatus: TryStatus?
  /// How far a version is that the owner agreed to on the computer of another person.
  private var ready: InstallationReady?
  private(set) var problem: String?
  private var taps = 0
  @ObservationIgnored private let stage: Stage
  @ObservationIgnored private let clock: any Clock<Duration>

  init(stage: Stage, clock: any Clock<Duration> = ContinuousClock()) {
    self.stage = stage
    self.clock = clock
  }

  /// When it changes the page is read again at once: the Mac said something new, its link went or came, or the owner
  /// did something here or can see the page again.
  struct Moment: Equatable {
    let news: Int
    let link: LinkState
    let taps: Int
    let isSigning: Bool
    let isInSight: Bool
  }
  var moment: Moment {
    Moment(
      news: stage.host.updates, link: stage.host.link, taps: taps, isSigning: stage.signing != nil,
      isInSight: stage.host.isInSight)
  }

  var look: UpdateLook {
    let look = UpdateLook.now(
      status, stage.host.link, releases: Self.releases, isPhone: Compat.deviceWord == "phone")
    guard let host = workspace?.hostedBy, stage.host.link.isLive else { return look }
    return look.hosted(by: host, status, ready)
  }
  private var workspace: Workspace? { stage.host as? Workspace }

  /// While the Mac waits for the owner's word it answers nothing of this.
  private var isAtWork: Bool { stage.host.link.isLive && !look.isBusy }
  var bots: [GrowthWords.Bot] { isAtWork ? GrowthWords.bots(status) : [] }
  var trials: [GrowthWords.Trial] { isAtWork ? GrowthWords.trials(features) : [] }
  var endings: [GrowthWords.Ending] {
    isAtWork ? GrowthWords.endings(status, now: .now) : []
  }
  /// What waits has the notes of all that it would bring, so what came before is told only without it.
  var news: [UpdateNews] {
    isAtWork && status?.available == nil ? (status?.news ?? []).filter { !$0.notes.isEmpty } : []
  }

  /// `end`: why this device could not go on in the last one, and `id`: which one that was. A device that came after one
  /// copy is in the next.
  func tryOut(_ end: TryOutEnd?, of id: String? = nil) -> TryOutLook? {
    guard isAtWork, let tryStatus else { return nil }
    let known = end == .cameLater && id != tryStatus.id ? nil : end
    return .now(
      tryStatus, end: known, runs: status?.current.version, offered: status?.available?.version)
  }

  /// The owner signs in to see the Mac drafts. A build that was not told has no button for it.
  static let releases: URL? = {
    guard let place = Bundle.main.object(forInfoDictionaryKey: "XinuRepository") as? String,
      place.wholeMatch(of: /[A-Za-z0-9._-]+\/[A-Za-z0-9._-]+/) != nil
    else { return nil }
    return URL(string: "https://github.com/\(place)/releases")
  }()

  /// What it said last stays while the Mac is away: during an update that is most of the time.
  func read() async {
    guard stage.host.isInSight, !Task.isCancelled else { return }
    if let now = try? await stage.host.updateStatus(), !Task.isCancelled { status = now }
    if let workspace, workspace.hostedBy != nil, stage.host.link.isLive,
      let now = try? await workspace.installation(), !Task.isCancelled
    {
      ready = now.ready
    }
    if isAtWork, stage.host.isInSight, !Task.isCancelled,
      let now = try? await stage.host.features(), !Task.isCancelled
    {
      features = now
    }
    if isAtWork, stage.host.isInSight, !Task.isCancelled { await readTryOut() }
  }

  private func readTryOut() async {
    do {
      let answer = try await stage.host.read("/try")
      tryStatus = try JSONDecoder().decode(JSONValue.self, from: answer).read(TryStatus.self)
    } catch DaemonError.refused {
      // An older Mac knows of none.
      tryStatus = nil
    } catch {}
  }

  /// Runs while the page is open, and begins again with each `moment`. What changes comes as an event. The looks in
  /// between are for a Mac that is being updated and cannot tell, and for a word that got lost.
  func follow() async {
    for looks in 1... {
      guard stage.host.isInSight, !Task.isCancelled else { return }
      await read()
      let isMoving =
        status?.state.map(UpdateLook.isMoving) == true || tryOut(nil)?.isMoving == true
        || ready?.state == .saving
      let mayMove = isMoving && looks < Self.quickLooks
      guard (try? await clock.sleep(for: mayMove ? Self.quick : Self.slow)) != nil else { return }
    }
  }

  private static let quick: Duration = .seconds(3)
  /// Ten minutes, longer than an update takes. After that nobody waits before the page.
  private static let quickLooks = 200
  /// As seldom as an idle app may (rule 30 of L35).
  private static let slow: Duration = .seconds(30)

  func take(_ step: UpdateLook.Step) async {
    taps += 1
    switch step {
    case .install(let offer): await sign(Self.release(offer))
    case .tonight(let offer): await sign(Self.release(offer, tonight: true))
    case .notTonight: await ask("DELETE /update/tonight")
    case .back(let previous):
      await sign(
        .rollback(
          OwnerRollback(
            expiresAt: 0, epoch: 0, deviceId: "", nonce: "", version: previous.version,
            dataFrom: previous.dataFrom)))
    case .again: await ask("POST /update/again")
    case .release(let url): _ = await stage.host.browse(url)
    }
  }

  private static func release(_ offer: UpdateOffer, tonight: Bool? = nil) -> OwnerBody {
    .release(
      OwnerRelease(
        expiresAt: 0, epoch: 0, deviceId: "", nonce: "", version: offer.version,
        commit: offer.commit, digest: offer.digest, tonight: tonight))
  }

  /// The owner has said yes to it. What went wrong is said on the page.
  func delete(_ aside: UpdateLook.Aside) async { await ask("DELETE /update/aside/\(aside.id)") }

  func compare(_ bot: GrowthWords.Bot) async {
    await stage.perform(OfferSurface.open(bot), card: nil)
  }

  func undo(_ version: String, of bot: Slug) async {
    await ask("POST /bots/\(bot)/shipped/\(version)/undo")
  }

  /// Without a bot it holds for all of them.
  func turn(_ feature: String, on: Bool, for bot: Slug?) async {
    var body: JSONObject = ["on": .bool(on)]
    if let bot { body["bot"] = .string(bot) }
    await ask("POST /features/\(feature)", body)
  }

  /// `version`: the one that is offered, to try it before it is installed.
  func makeTryOut(answering: Bool, version: String? = nil) async {
    var body: JSONObject = ["model": .bool(answering)]
    if let version { body["version"] = .string(version) }
    await ask("POST /try", body)
  }

  /// With what was chosen for it. It is named, so that no new one, which costs anew, is made in the place of one that is
  /// gone.
  func startTryOut(_ id: String) async {
    await ask("POST /try", ["model": .bool(tryStatus?.model ?? false), "id": .string(id)])
  }

  /// The one that the owner was asked about. Another device may have made a new one meanwhile, and that one stays.
  func deleteTryOut(_ id: String) async {
    let answer = await ask("DELETE /try", ["id": .string(id)])
    if case .object(let fields)? = answer, fields["deleted"] == .bool(false) {
      problem = Self.anotherIsThere
    }
  }
  static let anotherIsThere =
    "That try-out was gone already. The one that is there now is another one, and it stays."
  static let isGone = "This try-out is not there any more, so it cannot start again."

  func open(_ client: Client?) async {
    problem = nil
    do {
      try await client?.openTryOut()
      if client?.tryOut == nil { await read() }
    } catch { problem = Words.problem(error) }
  }

  @discardableResult
  private func ask(_ route: String, _ body: JSONObject = [:]) async -> JSONValue? {
    problem = nil
    do {
      let answer = try await stage.host.now(Mutation(kind: .other, route: route, body: body))
      await read()
      return answer
    } catch DaemonError.refused(let body) where body.details?["reason"] == .string("no_try") {
      await read()
      problem = Self.isGone
    } catch { problem = Words.problem(error) }
    return nil
  }

  private func sign(_ body: OwnerBody) async {
    await stage.perform(.sign(.owner(body)), card: nil)
  }
}

struct UpdateScreen: View {
  @State private var model: UpdateModel
  @State private var goes: UpdateLook.Aside?
  @Environment(Client.self) private var client: Client?
  private let isSheet: Bool

  init(stage: Stage, isSheet: Bool = false) {
    self.isSheet = isSheet
    _model = State(initialValue: UpdateModel(stage: stage))
  }

  var body: some View {
    let look = model.look
    SidePage("Update", id: "update", isSheet: isSheet) {
      VStack(spacing: Space.l) {
        Hero(
          .app, state: look.isBusy ? .working : Self.state(look.tone),
          title: Text(verbatim: look.title), line: look.text.map { Text(verbatim: $0) })
        if let notes = look.notes {
          UpdateCard(title: "What is new", id: "update.notes") {
            Text(MarkedText.attributed(notes))
          }
        }
        NewsParts(news: model.news)
        ForEach(model.bots) { bot in
          BotPart(bot: bot) {
            Task { await model.compare(bot) }
          } undo: { version in
            Task { await model.undo(version, of: bot.slug) }
          }
        }
        ForEach(model.trials) { trial in
          TrialPart(trial: trial) { on, bot in
            Task { await model.turn(trial.id, on: on, for: bot) }
          }
        }
        if !model.endings.isEmpty { EndingsPart(endings: model.endings) }
        if let tryOut = model.tryOut(client?.tryOutEnd, of: client?.tryOutStatus?.id) {
          TryOutPart(look: tryOut) { answers, version in
            Task { await model.makeTryOut(answering: answers, version: version) }
          } startAgain: { id in
            Task { await model.startTryOut(id) }
          } open: {
            Task { await model.open(client) }
          } delete: { id in
            Task { await model.deleteTryOut(id) }
          }
        }
        ForEach(look.asides) { aside in
          UpdateCard(title: aside.title, id: "update.aside") {
            Text(verbatim: aside.text)
            Pill("Delete it", .danger, size: .small, id: "update.aside.delete") { goes = aside }
              .padding(.top, Space.xs)
          }
        }
        small(look.added, id: "update.added")
        small(look.foot, id: "update.foot")
        if let problem = model.problem {
          Text(verbatim: problem).font(Letters.second).foregroundStyle(Tint.danger)
            .accessibilityIdentifier("update.problem")
        }
      }
      .multilineTextAlignment(.center)
      .padding(.horizontal, Space.page).padding(.top, Compat.isPhone ? Space.xl : 0)
      .frame(maxWidth: Size.column).frame(maxWidth: .infinity)
    } buttons: {
      if let step = look.step {
        Pill(size: .large, id: "update.step") {
          Task { await model.take(step) }
        } words: {
          Text(Self.words(step))
        }
      }
      if let later = look.later {
        Pill(.pale, size: .large, id: "update.later") {
          Task { await model.take(later) }
        } words: {
          Text(Self.words(later))
        }
      }
      if let other = look.other {
        Pill(.pale, size: .large, id: "update.back") {
          Task { await model.take(.back(other)) }
        } words: {
          Text("Go back to \(other.version)")
        }
      }
    }
    .confirmationDialog(
      "Delete what was put aside?",
      isPresented: Binding(get: { goes != nil }, set: { if !$0 { goes = nil } }),
      titleVisibility: .visible, presenting: goes
    ) { aside in
      Button("Delete it", role: .destructive) { Task { await model.delete(aside) } }
    } message: { _ in
      Text("What came in between the update and your way back is then gone for good.")
    }
    .task(id: model.moment) { await model.follow() }
  }

  @ViewBuilder private func small(_ words: String?, id: String) -> some View {
    if let words {
      Text(verbatim: words).font(Letters.small).foregroundStyle(Tint.text2)
        .accessibilityIdentifier(id)
    }
  }

  private static func state(_ tone: UpdateLook.Tone) -> AvatarState {
    switch tone {
    case .quiet: .idle
    case .good: .done
    case .warn: .waiting
    }
  }

  private static func words(_ step: UpdateLook.Step) -> LocalizedStringKey {
    switch step {
    case .install(let offer): "Update to \(offer.version)"
    case .tonight: "Tonight"
    case .notTonight: "Not tonight"
    case .back(let previous): "Go back to \(previous.version)"
    case .again(let version): "Try \(version) again"
    case .release: "Open the download"
    }
  }
}

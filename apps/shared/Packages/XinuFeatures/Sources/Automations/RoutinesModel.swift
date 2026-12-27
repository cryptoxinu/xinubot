import Foundation
import Observation
import XinuCards
import XinuProtocol
import XinuStore
import XinuSync

/// The routines as the Mac said them last. It stands while the app is open, so that a page is never empty on its way.
@MainActor @Observable
final class RoutineShelf {
  fileprivate(set) var all: [AutomationView]?
  /// Changes that were left before they were saved, each with what it started from, by the routine.
  var drafts: [String: Left] = [:]

  struct Left {
    let from: RoutineDraft
    let draft: RoutineDraft
  }

  static func of(_ stage: Stage) -> RoutineShelf { stage.lasting("routines") { RoutineShelf() } }
}

/// What the bots do by themselves, and what the owner does with one: stop it, start it now, approve it.
@MainActor @Observable
final class RoutinesModel {
  private(set) var problem: String?
  /// The routine that something is on its way for.
  private(set) var busy: String?
  /// What became of the last act, by the routine.
  private(set) var said: [String: String] = [:]
  private(set) var refused: [String: String] = [:]
  /// Those that the owner took the tick from.
  private var passedOver: Set<String> = []

  let bot: Slug?
  @ObservationIgnored let stage: Stage
  @ObservationIgnored private let clock: () -> Date
  let shelf: RoutineShelf

  /// Without a bot: those of all of them.
  init(bot: Slug?, stage: Stage, now: @escaping () -> Date = { .now }) {
    (self.bot, self.stage, clock) = (bot, stage, now)
    shelf = .of(stage)
  }

  var now: Date { clock() }
  var isLoaded: Bool { shelf.all != nil }
  var isLive: Bool { stage.host.link.isLive }

  /// Those that stand still or wait come first, and then the one that starts next.
  var routines: [AutomationView] {
    func rank(_ view: AutomationView) -> Int {
      switch view.state {
      case .needsApproval, .held: 0
      case .on: 1
      case .off: 2
      }
    }
    return (shelf.all ?? []).filter { bot == nil || $0.bot == bot }.sorted {
      (rank($0), $0.next.first ?? .max, $0.name, $0.place)
        < (rank($1), $1.next.first ?? .max, $1.name, $1.place)
    }
  }

  func routine(_ bot: Slug, _ slug: Slug) -> AutomationView? {
    shelf.all?.first { $0.bot == bot && $0.slug == slug }
  }

  func load() async {
    do {
      shelf.all = try JSONDecoder().decode(
        AutomationsAnswer.self, from: await stage.host.read("/automations")
      ).automations
      problem = nil
    } catch is CancellationError {} catch { problem = Words.problem(error) }
  }

  // MARK: One signature for several

  /// Those that wait for the owner's approval.
  var asking: [AutomationView] { routines.filter(\.isAsking) }
  var picked: [AutomationView] { asking.filter { isPicked($0) } }
  func isPicked(_ view: AutomationView) -> Bool { !passedOver.contains(view.place) }
  func pick(_ view: AutomationView, _ isPicked: Bool) {
    if isPicked { passedOver.remove(view.place) } else { passedOver.insert(view.place) }
  }

  /// Opens the sheet that shows each of them in full. It names the version that stands on this page, so one that has
  /// changed since is not approved by it.
  func approve(_ views: [AutomationView]) async {
    let refs = views.compactMap(\.sheet?.ref)
    guard isLive, !refs.isEmpty else { return }
    let body = OwnerAutomation(
      expiresAt: 0, epoch: 0, deviceId: "", nonce: "", purpose: .enable, items: refs)
    await stage.perform(.sign(.owner(.automation(body))), card: nil)
  }

  // MARK: Acts

  func startNow(_ view: AutomationView) async {
    guard view.canStartNow, await send(view, "run") else { return }
    said[view.place] = "Started."
  }

  /// Less needs no signature.
  func pause(_ view: AutomationView) async {
    _ = await send(view, "state", ["state": .string("pause")])
  }
  func turnOff(_ view: AutomationView) async {
    _ = await send(view, "state", ["state": .string("disable")])
  }

  private func send(_ view: AutomationView, _ act: String, _ body: JSONObject = [:]) async -> Bool {
    guard busy == nil, isLive else { return false }
    busy = view.place
    defer { busy = nil }
    (said[view.place], refused[view.place]) = (nil, nil)
    var isDone = false
    do {
      _ = try await stage.host.now(
        Mutation(kind: .other, route: "POST /automations/\(view.place)/\(act)", body: body))
      isDone = true
    } catch is CancellationError {} catch { refused[view.place] = RoutineWords.problem(error) }
    // Also after a refusal: something has changed that this page does not show yet.
    await load()
    return isDone
  }

  // MARK: Where a hold ends, and words to the bot

  func end(_ hold: RoutineHold, of view: AutomationView) async {
    switch hold.end {
    case .approval: await approve([view])
    case .connection(let account):
      await stage.perform(
        .open(surface: ConnectionsSurface.id, ConnectionsSurface.repairing(account)), card: nil)
    case .result: if let thread = view.threadId { stage.talk = thread }
    case .unknown: break
    }
  }

  /// Leads to the talk with its bot, with the routine named above the field. The owner ends the sentence and sends it.
  func sayInWords(_ view: AutomationView, _ words: String = "") async {
    guard busy == nil else { return }
    busy = view.place
    defer { busy = nil }
    refused[view.place] = nil
    do {
      let thread = try await talk(view)
      stage.wish = Wish(
        bot: view.bot, thread: thread, words: words, about: RoutineWords.about(view))
      stage.talk = thread
    } catch is CancellationError {} catch { refused[view.place] = RoutineWords.problem(error) }
  }

  private func talk(_ view: AutomationView) async throws -> ThreadId {
    if let thread = view.threadId { return thread }
    let made = try await stage.host.now(
      Mutation(
        kind: .other, route: "POST /threads",
        body: ["bot": .string(view.bot), "space": .string(view.space)]))
    guard case .object(let answer) = made, case .object(let thread)? = answer["thread"],
      case .string(let id)? = thread["id"], thread["bot"] == .string(view.bot)
    else { throw DaemonError.unreadable }
    return id
  }
}

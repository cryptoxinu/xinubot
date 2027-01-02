import Foundation
import Observation
import XinuCards
import XinuProtocol
import XinuStore
import XinuSync

/// The routines as the Mac said them last. They stand while the app is open and are kept on this device, so that a page is
/// never empty on its way.
@MainActor @Observable
final class RoutineShelf {
  /// Under which name this device keeps them.
  static let name = "routines"

  fileprivate var read: ListRead<AutomationsAnswer>?
  fileprivate var isCopy = true
  /// Changes that were left before they were saved, each with what it started from, by the routine.
  var drafts: [String: OpenRoutine] = [:]
  /// Of these routines a change went with a removal, and the owner has not been told yet.
  var lost: Set<String> = []

  /// Lets go of what may still have words that were removed.
  fileprivate func forget(before purges: Int) {
    if let read, read.purges != purges { self.read = nil }
    for (place, left) in drafts where left.purges != purges {
      drafts[place] = nil
      lost.insert(place)
    }
  }

  static func of(_ stage: Stage) -> RoutineShelf { stage.lasting("routines") { RoutineShelf() } }
}

extension AutomationView {
  /// Which one the owner has before them. The tag is another one after every change, and for one that was made anew under
  /// the same name. A Mac from before it knows only the numbers, and takes nothing that it does not know.
  var seen: JSONValue {
    var seen: JSONObject = ["version": .integer(Int64(version))]
    seen["approvedVersion"] = approvedVersion.map { .integer(Int64($0)) }
    seen["tag"] = tag.map { .string($0) }
    return .object(seen)
  }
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
  /// What was read. After a removal it is nothing until it has been read again, and also while one may have been missed.
  var read: ListRead<AutomationsAnswer>? {
    shelf.read.flatMap { stage.host.isClean($0.purges) ? $0 : nil }
  }
  var isLoaded: Bool { read != nil }
  var age: ListAge { ListAge(readAt: read.map { Date(millis: $0.readAt) }, isCopy: isCopy) }
  private var isCopy: Bool { read == nil || shelf.isCopy }
  /// By what is only a copy nothing is signed, started or stopped.
  var canAct: Bool { stage.host.link.isLive && !isCopy }

  /// Those that stand still or wait come first, and then the one that starts next.
  var routines: [AutomationView] {
    func rank(_ view: AutomationView) -> Int {
      switch view.state {
      case .needsApproval, .held: 0
      case .on: 1
      case .off: 2
      }
    }
    return (read?.list.automations ?? []).filter { bot == nil || $0.bot == bot }.sorted {
      (rank($0), $0.next.first ?? .max, $0.name, $0.place)
        < (rank($1), $1.next.first ?? .max, $1.name, $1.place)
    }
  }

  func routine(_ bot: Slug, _ slug: Slug) -> AutomationView? {
    read?.list.automations.first { $0.bot == bot && $0.slug == slug }
  }

  func load() async {
    await showCopy()
    let host = stage.host
    if !host.link.isLive { shelf.isCopy = true }
    let asked = now
    do {
      let answer = try await host.readList(RoutineShelf.name, at: asked.millis) {
        let all = try JSONDecoder().decode(
          AutomationsAnswer.self, from: await host.read("/automations"))
        // What rests since a restore has a page of its own.
        return AutomationsAnswer(automations: all.automations)
      }
      (shelf.read, shelf.isCopy) = (answer, false)
      problem = nil
    } catch is CancellationError {} catch {
      shelf.isCopy = true
      problem = Words.problem(error)
    }
  }

  /// What this device kept, for as long as the Mac has not answered.
  func showCopy() async {
    let host = stage.host
    shelf.forget(before: host.purges)
    guard shelf.read == nil,
      let copy = await host.copy(of: RoutineShelf.name, as: AutomationsAnswer.self),
      shelf.read == nil
    else { return }
    (shelf.read, shelf.isCopy) = (copy, true)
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
    if let view = views.first, views.count == 1, let proposal = view.proposal {
      return await sign(proposal, of: view)
    }
    let refs = views.compactMap(\.sheet?.ref)
    guard canAct, !refs.isEmpty else { return }
    let body = OwnerAutomation(
      expiresAt: 0, epoch: 0, deviceId: "", nonce: "", purpose: .enable, items: refs)
    await stage.perform(.sign(.owner(.automation(body))), card: nil)
  }

  /// One that opens something at home takes the signature on its own text.
  private func sign(_ proposal: ProposalId, of view: AutomationView) async {
    guard canAct else { return }
    refused[view.place] = nil
    do {
      // It was answered elsewhere, or another one took its place.
      guard let found = try await stage.host.suggestion(proposal) else { return await load() }
      await stage.perform(.sign(.owner(found.yes)), card: nil)
    } catch is CancellationError {} catch { refused[view.place] = RoutineWords.problem(error) }
  }

  // MARK: Acts

  func startNow(_ view: AutomationView) async {
    guard view.canStartNow, let answer = await send(view, "run") else { return }
    said[view.place] = RoutineWords.begun(try? answer.read(AutomationRunAnswer.self))
  }

  /// Less needs no signature.
  func pause(_ view: AutomationView) async {
    _ = await send(view, "state", ["state": .string("pause")])
  }
  func turnOff(_ view: AutomationView) async {
    _ = await send(view, "state", ["state": .string("disable")])
  }
  /// What it could do to others without a question asks again each time.
  func askFirst(_ view: AutomationView) async {
    _ = await send(view, "state", ["state": .string("ask_first")])
  }

  /// `view`: as it stood on the screen. The Mac does nothing when another version is there by now.
  private func send(
    _ view: AutomationView, _ act: String, _ body: JSONObject = [:]
  ) async -> JSONValue? {
    guard busy == nil, canAct else { return nil }
    busy = view.place
    defer { busy = nil }
    (said[view.place], refused[view.place]) = (nil, nil)
    var body = body
    body["seen"] = view.seen
    var answer: JSONValue?
    do {
      answer = try await stage.host.now(
        Mutation(kind: .other, route: "POST /automations/\(view.place)/\(act)", body: body))
    } catch is CancellationError {} catch { refused[view.place] = RoutineWords.problem(error) }
    // Also after a refusal: something has changed that this page does not show yet.
    await load()
    return answer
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

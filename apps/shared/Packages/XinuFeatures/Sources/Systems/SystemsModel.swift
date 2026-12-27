import Foundation
import Observation
import XinuCards
import XinuProtocol
import XinuStore
import XinuSync

/// The systems as the Mac said them last. They stand while the app is open and are kept on this device.
@MainActor @Observable
final class SystemShelf {
  /// Under which name this device keeps them.
  static let name = "systems"

  fileprivate var read: ListRead<SystemsAnswer>?
  fileprivate var isCopy = true

  /// Lets go of what may still have words that were removed.
  fileprivate func forget(before purges: Int) {
    if let read, read.purges != purges { self.read = nil }
  }

  static func of(_ stage: Stage) -> SystemShelf { stage.lasting("systems") { SystemShelf() } }
}

extension SystemView {
  /// The two that name it, as they stand in its address.
  var place: String { "\(bot)/\(slug)" }
}

/// What the bots have built, and what the owner does with it. The device key is enough for all of it.
@MainActor @Observable
final class SystemsModel {
  private(set) var problem: String?
  /// The system that something is on its way for.
  private(set) var busy: String?
  /// What was not done, by the system.
  private(set) var refused: [String: String] = [:]
  /// What a second yes would do, by the system: a device that was never the owner's had a part in that version.
  private(set) var secondYes: [String: SystemStateRequest.State] = [:]
  /// The last runs of one of them, once they were asked for.
  private(set) var runs: [String: [SystemRun]] = [:]

  let bot: Slug?
  @ObservationIgnored let stage: Stage
  @ObservationIgnored private let clock: () -> Date
  private let shelf: SystemShelf

  /// Without a bot: those of all of them.
  init(bot: Slug?, stage: Stage, now: @escaping () -> Date = { .now }) {
    (self.bot, self.stage, clock) = (bot, stage, now)
    shelf = .of(stage)
  }

  var now: Date { clock() }
  /// After a removal it is nothing until it has been read again, and also while one may have been missed.
  private var read: ListRead<SystemsAnswer>? {
    shelf.read.flatMap { stage.host.isClean($0.purges) ? $0 : nil }
  }
  var isLoaded: Bool { read != nil }
  private var isCopy: Bool { read == nil || shelf.isCopy }
  var age: ListAge { ListAge(readAt: read.map { Date(millis: $0.readAt) }, isCopy: isCopy) }
  /// By what is only a copy nothing is started or stopped.
  var canAct: Bool { stage.host.link.isLive && !isCopy }

  private var all: [SystemView] {
    (read?.list.systems ?? []).filter { bot == nil || $0.bot == bot }
  }
  /// Those with something wrong come first, and then by name.
  var systems: [SystemView] {
    func rank(_ system: SystemView) -> Int {
      system.state == .on ? (system.healthWords == nil ? 1 : 0) : system.state == .held ? 0 : 2
    }
    return all.filter { $0.state != .removed }.sorted {
      (rank($0), $0.name, $0.place) < (rank($1), $1.name, $1.place)
    }
  }
  /// The one that was removed last stands first.
  var removed: [SystemView] {
    all.filter { $0.state == .removed }.sorted { ($0.removedAt ?? 0) > ($1.removedAt ?? 0) }
  }
  func system(_ bot: Slug, _ slug: Slug) -> SystemView? {
    all.first { $0.bot == bot && $0.slug == slug }
  }

  func load() async {
    await showCopy()
    let host = stage.host
    if !host.link.isLive { shelf.isCopy = true }
    do {
      let answer = try await host.readList(SystemShelf.name, at: now.millis) {
        try JSONDecoder().decode(SystemsAnswer.self, from: await host.read("/systems"))
      }
      (shelf.read, shelf.isCopy) = (answer, false)
      problem = nil
    } catch is CancellationError {} catch {
      shelf.isCopy = true
      problem = Words.problem(error)
    }
  }

  /// How its last runs went. Without the Mac they are left out, and nothing keeps them.
  func loadRuns(_ bot: Slug, _ slug: Slug) async {
    let place = "\(bot)/\(slug)"
    let purges = stage.host.purges
    guard let data = try? await stage.host.read("/systems/\(place)"),
      let answer = try? JSONDecoder().decode(SystemAnswer.self, from: data),
      stage.host.isClean(purges)
    else {
      runs[place] = nil
      return
    }
    runs[place] = answer.runs
  }

  /// What this device kept, for as long as the Mac has not answered.
  private func showCopy() async {
    let host = stage.host
    shelf.forget(before: host.purges)
    guard shelf.read == nil,
      let copy = await host.copy(of: SystemShelf.name, as: SystemsAnswer.self), shelf.read == nil
    else { return }
    (shelf.read, shelf.isCopy) = (copy, true)
  }

  // MARK: Acts

  /// True when it was done. Each act that has a way back offers it.
  @discardableResult
  func set(
    _ system: SystemView, _ state: SystemStateRequest.State, evenSo: Bool = false
  ) async -> Bool {
    let isDone = await send(system, Self.mutation(system, state, evenSo: evenSo), state) != nil
    if isDone {
      let back: SystemStateRequest.State? =
        switch state {
        case .remove: .restore
        case .pause, .stop: .resume
        case .resume, .rollback, .restore, .unknown: nil
        }
      stage.done = DoneLine(
        SystemWords.done(state, system.name), undo: back.map { Self.mutation(system, $0) })
    }
    return isDone
  }

  func start(_ step: SystemStep, of system: SystemView) async {
    let tap = Mutation(
      kind: .other, route: "POST /systems/\(system.place)/steps/\(step.name)/run", body: [:])
    if await send(system, tap) != nil {
      stage.done = DoneLine("Started. What it finds comes to your talk.")
    }
  }

  /// Opens a page. One that is not beside its bot is put there first: that is what a tap on it asks for.
  func open(_ page: SystemPagePlace, of system: SystemView, isKept: Bool) async {
    guard let id = page.viewId else { return }
    if page.removed == true || !isKept {
      let step = page.removed == true ? "restore" : "keep"
      let back = Mutation(kind: .other, route: "POST /views/\(id)/\(step)", body: [:])
      guard await send(system, back) != nil else { return }
    }
    stage.pageView = id
  }

  private static func mutation(
    _ system: SystemView, _ state: SystemStateRequest.State, evenSo: Bool = false
  ) -> Mutation {
    var body: JSONObject = ["state": .string(state.rawValue)]
    if evenSo { body["evenSo"] = .bool(true) }
    return Mutation(kind: .other, route: "POST /systems/\(system.place)/state", body: body)
  }

  private func send(
    _ system: SystemView, _ mutation: Mutation, _ state: SystemStateRequest.State? = nil
  ) async -> JSONValue? {
    guard busy == nil, canAct else { return nil }
    busy = system.place
    defer { busy = nil }
    (refused[system.place], secondYes[system.place]) = (nil, nil)
    var answer: JSONValue?
    do { answer = try await stage.host.now(mutation) } catch is CancellationError {} catch {
      refused[system.place] = SystemWords.problem(error)
      if SystemWords.isOfStranger(error) { secondYes[system.place] = state }
    }
    // Also after a refusal: something has changed that this page does not show yet.
    await load()
    return answer
  }

  /// Leads to the talk with its bot, with the system named above the field. The owner says what is to be different.
  func sayInWords(_ system: SystemView) async {
    guard busy == nil else { return }
    busy = system.place
    defer { busy = nil }
    (refused[system.place], secondYes[system.place]) = (nil, nil)
    do {
      let thread = try await talk(system)
      stage.wish = Wish(
        bot: system.bot, thread: thread, words: "", about: SystemWords.about(system))
      stage.talk = thread
    } catch is CancellationError {} catch { refused[system.place] = SystemWords.problem(error) }
  }

  private func talk(_ system: SystemView) async throws -> ThreadId {
    if let thread = system.threadId { return thread }
    let made = try await stage.host.now(
      Mutation(
        kind: .other, route: "POST /threads",
        body: ["bot": .string(system.bot), "space": .string(system.space)]))
    guard case .object(let answer) = made, case .object(let thread)? = answer["thread"],
      case .string(let id)? = thread["id"], thread["bot"] == .string(system.bot)
    else { throw DaemonError.unreadable }
    return id
  }
}

// MARK: The search over all bots

/// What the search over all bots finds of the systems.
struct SystemsFound: Equatable {
  /// The page with all of them was meant.
  var hasList = false
  var systems: [SystemView] = []
  var isEmpty: Bool { !hasList && systems.isEmpty }
}

extension SystemsModel {
  /// By name. A search that has not begun finds none.
  static func found(_ search: String, on stage: Stage) -> SystemsFound {
    let words = search.trimmingCharacters(in: .whitespaces)
    guard !words.isEmpty else { return SystemsFound() }
    return SystemsFound(
      hasList: SystemWords.title.localizedStandardContains(words),
      systems: SystemsModel(bot: nil, stage: stage).systems.filter {
        $0.name.localizedStandardContains(words)
      })
  }
}

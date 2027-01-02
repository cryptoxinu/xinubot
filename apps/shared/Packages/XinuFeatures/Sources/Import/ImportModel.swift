import Foundation
import Observation
import XinuCards
import XinuCompat
import XinuProtocol
import XinuStore
import XinuSync

/// From a folder of an earlier assistant to a list of what can be kept of it. The Mac reads it, first only to say what
/// is there. No name of a file, no space and no time zone is asked for.
@MainActor @Observable
final class ImportModel {
  enum Step: Equatable {
    /// The picker of the system is open, or was closed without a pick.
    case picking
    case looking
    /// The Mac has said what is there. Nothing was asked for yet.
    case found(ImportFound)
    case reading
    case list
    case failed(String)
  }

  private(set) var step = Step.picking
  private(set) var list: ImportList?
  /// What the one tap keeps. It begins as the Mac proposes it.
  private(set) var ticked: Set<ProposalId> = []
  /// Whether the line of the old conversations is ticked, which it is until the owner says otherwise.
  private var wantsChats = true
  /// What stands in full in a line that is too long for the list, once the owner has opened it.
  private(set) var wholes: [ProposalId: String] = [:]
  private(set) var isBusy = false
  /// Why the last tap did not go through.
  private(set) var problem: String?
  let workspace: Workspace
  @ObservationIgnored private let stage: Stage
  @ObservationIgnored private let space: Slug
  /// The bot that the owner named: "into Atlas".
  @ObservationIgnored private let into: Slug?
  @ObservationIgnored private let pause: Duration
  /// What was picked, as the Mac takes it.
  @ObservationIgnored private var source: JSONObject = [:]
  private(set) var importId: String?
  /// Lines whose tick the owner has changed. A list that is read again does not take that back.
  @ObservationIgnored private var touched: Set<ProposalId> = []

  /// `importId`: the list of an import from before.
  init(
    _ workspace: Workspace, _ stage: Stage, space: Slug, into: Slug? = nil,
    importId: String? = nil, pause: Duration = .milliseconds(500)
  ) {
    self.workspace = workspace
    self.stage = stage
    self.space = space
    self.into = into
    self.importId = importId
    self.pause = pause
    if importId != nil { step = .reading }
  }

  // MARK: What is there

  /// On the Mac of the bots the folder is read where it is. From any other device it goes there as an archive, and also
  /// when the Mac may not open the folder by itself.
  func take(_ picked: URL) async {
    guard !isBusy else { return }
    isBusy = true
    defer { isBusy = false }
    step = .looking
    do {
      if workspace.isOnHost, picked.hasDirectoryPath {
        source = ["root": .string(Self.path(of: picked))]
        if let found = try await look() {
          step = .found(found)
          return
        }
      }
      source = ["archive": .string(try await workspace.handOver(picked))]
      guard let found = try await look() else { throw ImportFailure(reason: nil) }
      step = .found(found)
    } catch is CancellationError {} catch { step = .failed(ImportWords.problem(error)) }
  }

  /// What another assistant answered when it was asked what it knows. There is nothing to look through first.
  func take(pasted text: String) async {
    guard !isBusy, !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { return }
    source = ["text": .string(text)]
    await bringOver()
  }

  private static func path(of folder: URL) -> String {
    let path = folder.path(percentEncoded: false)
    return path.count > 1 && path.hasSuffix("/") ? String(path.dropLast()) : path
  }

  /// Nil when the Mac may not read this folder where it is.
  private func look() async throws -> ImportFound? {
    let id = try await start(isDry: true)
    do { return ImportFound(try await end(of: id)) } catch let failure as ImportFailure
      where failure.asksForCopy && source["root"] != nil
    { return nil }
  }

  private func start(isDry: Bool) async throws -> String {
    var input = source
    input["space"] = .string(space)
    input["dryRun"] = .bool(isDry)
    if let into { input["targetBot"] = .string(into) }
    let answer = try await workspace.now(
      Mutation(
        kind: .other, route: "POST /imports",
        body: ["kind": .string("folder"), "input": .object(input)]))
    guard case .object(let fields) = answer, case .string(let id)? = fields["importId"] else {
      throw DaemonError.unreadable
    }
    return id
  }

  /// Waits until the Mac is through. A connection that goes away meanwhile stops nothing there.
  private func end(of id: String) async throws -> JSONValue {
    while true {
      do {
        let now: ImportAnswer = try await workspace.load("/imports/\(id)")
        if now.state == .ready { return now.report }
        if now.state == .failed { throw ImportFailure(now.report) }
      } catch let error where error is TransportError || !workspace.link.isLive {
        if error is ImportFailure { throw error }
        try Task.checkCancellation()
      }
      try await Task.sleep(for: pause)
    }
  }

  // MARK: The list

  func bringOver() async {
    guard !isBusy else { return }
    isBusy = true
    defer { isBusy = false }
    step = .reading
    do {
      let id = try await start(isDry: false)
      importId = id
      _ = try await end(of: id)
      try await readAll(id)
      step = .list
    } catch is CancellationError {} catch { step = .failed(ImportWords.problem(error)) }
  }

  /// The list as it is now: at the start of one from before, with each connection and after each signature.
  func read() async {
    guard let importId, !isBusy else { return }
    do {
      if step == .reading { _ = try await end(of: importId) }
      try await readAll(importId)
      step = .list
    } catch is CancellationError {} catch {
      if list == nil { step = .failed(ImportWords.problem(error)) }
    }
  }

  /// What was read until now stays and is on the list.
  func stop() async {
    guard step == .reading, let importId else { return }
    do {
      try await workspace.now(Mutation(kind: .other, route: "POST /imports/\(importId)/stop"))
    } catch { problem = Words.problem(error) }
  }

  private func readAll(_ id: String) async throws {
    var all: ImportList = try await workspace.load("/imports/\(id)/list")
    while let next = all.next {
      let more: ImportList = try await workspace.load("/imports/\(id)/list?after=\(next)")
      all.known += more.known
      all.next = more.next
    }
    list = all
    let kept = ticked.intersection(touched)
    ticked = kept.union(
      all.known.filter { $0.ticked && $0.isPlain && !touched.contains($0.proposalId) }
        .map(\.proposalId))
    ticked.formIntersection(all.known.map(\.proposalId))
  }

  /// All of a line that is cut in the list, as its suggestion has it.
  func open(_ line: ImportedLine) async {
    guard wholes[line.proposalId] == nil else { return }
    do {
      guard let asked = try await workspace.suggestion(line.proposalId) else {
        return await reread()
      }
      var text = asked.diff
      if let sha = asked.diffBlob {
        text = String(decoding: try await workspace.blob(sha), as: UTF8.self)
      }
      wholes[line.proposalId] = text
      problem = nil
    } catch is CancellationError {} catch { problem = Words.problem(error) }
  }

  /// Of lines that say something of the same thing one can be true.
  func toggle(_ line: ImportedLine) {
    guard line.isPlain else { return }
    touched.insert(line.proposalId)
    if ticked.remove(line.proposalId) != nil { return }
    if let about = line.about {
      for other in list?.known ?? [] where other.about == about {
        if ticked.remove(other.proposalId) != nil { touched.insert(other.proposalId) }
      }
    }
    ticked.insert(line.proposalId)
  }

  /// The old conversations go with the one tap too, unless they are here or on their way.
  var keepsChats: Bool { wantsChats && canKeepChats }
  private var canKeepChats: Bool { list?.conversations?.canBeKept == true }
  func toggleChats() { if canKeepChats { wantsChats.toggle() } }
  /// How many lines have a tick.
  var count: Int { ticked.count + (keepsChats ? 1 : 0) }

  /// While the Mac still reads the conversations, their line says so, and then what has come of it.
  func followChats() async {
    while let importId, list?.conversations?.state == .reading {
      do { try await Task.sleep(for: pause) } catch { return }
      let now: ImportList? = try? await workspace.load("/imports/\(importId)/list")
      if let now, now.importId == self.importId { list?.conversations = now.conversations }
    }
  }

  /// So many lines the Mac takes in one call.
  static let atOnce = 100

  /// The one tap. Each call is kept as a whole or not at all, and one that did not arrive is only sent again.
  func keep() async {
    guard let importId, let list, !isBusy else { return }
    let lines = list.known.map(\.proposalId).filter(ticked.contains)
    let withChats = keepsChats
    guard !lines.isEmpty || withChats else { return }
    var calls = stride(from: 0, to: lines.count, by: Self.atOnce).map {
      Array(lines[$0..<min($0 + Self.atOnce, lines.count)])
    }
    if calls.isEmpty { calls = [[]] }
    await work {
      for (index, some) in calls.enumerated() {
        var body: JSONObject = ["proposalIds": .array(some.map(JSONValue.string))]
        if withChats, index == calls.count - 1 { body["conversations"] = .bool(true) }
        try await self.workspace.now(
          Mutation(kind: .other, route: "POST /imports/\(importId)/keep", body: body))
      }
    }
  }

  /// One thing with a tap of its own: a line that is sensitive or stands against what is known, a task, a routine, who
  /// somebody is.
  func answer(_ id: ProposalId, _ decision: Decision, replaces: Bool = false) async {
    var body: JSONObject = ["decision": .string(decision.rawValue)]
    if replaces { body["confirmReplace"] = .bool(true) }
    do {
      try await attempt {
        try await self.workspace.now(
          Mutation(kind: .other, route: "POST /proposals/\(id)/resolve", body: body))
      }
    } catch DaemonError.refused(let refusal) where refusal.code == .needsApproval {
      await sign(id)
    } catch is CancellationError {} catch { problem = Words.problem(error) }
    await reread()
  }
  enum Decision: String { case accept, reject }

  /// A bot, and all else that the Mac wants the owner's face for.
  func sign(_ id: ProposalId) async {
    guard let importId else { return }
    do {
      guard let asked = try await workspace.suggestion(id) else { return await reread() }
      // The signature takes the place of the sheet on the phone, and the same list comes back after it.
      if Compat.isPhone { stage.surface = ImportSurface.list(importId, space: space) }
      await stage.perform(.sign(.owner(asked.yes)), card: nil)
    } catch is CancellationError {} catch { problem = Words.problem(error) }
  }

  private func work(_ all: () async throws -> Void) async {
    do { try await attempt(all) } catch is CancellationError {} catch {
      problem = ImportWords.tapProblem(error)
    }
    await reread()
  }

  private func attempt(_ all: () async throws -> Void) async throws {
    guard !isBusy else { return }
    isBusy = true
    defer { isBusy = false }
    problem = nil
    try await all()
  }

  /// After an answer, whatever became of it.
  private func reread() async {
    guard let importId else { return }
    try? await readAll(importId)
  }
}

extension ImportedLine {
  /// It can go with the one tap. Others are answered by themselves.
  var isPlain: Bool { sensitive != true && contradicts == nil }
}

extension ImportedChats {
  /// A tap brings them, or the rest of them. Without the folder none does.
  var canBeKept: Bool { [.open, .failed].contains(state) && pickAgain != true }
}

extension ImportList {
  /// Something came of it, or still can. One that was taken back holds nothing.
  var holdsAnything: Bool {
    kept > 0 || conversations != nil
      || ![known.count, bots.count, tasks.count, routines.count, people.count].allSatisfy {
        $0 == 0
      }
  }
  /// Nothing here waits for an answer. Conversations whose folder is needed again have none to give.
  var isDone: Bool {
    known.isEmpty
      && ([nil, .kept].contains(conversations?.state) || conversations?.pickAgain == true)
      && ![bots.map(\.state), (tasks + routines + people).map(\.state)].joined()
        .contains(.open)
  }
}

/// What the Mac has found, one number for each kind, and why it left out a file.
struct ImportFound: Equatable {
  struct Skipped: Equatable, Identifiable {
    let id: Int
    let source: String
    let reason: String
  }
  var bots = 0
  var known = 0
  var tasks = 0
  var routines = 0
  var conversations = 0
  var notRead = 0
  var skipped: [Skipped] = []

  init() {}
  init(_ report: JSONValue) {
    guard case .object(let fields) = report else { return }
    if case .object(let found)? = fields["found"] {
      let count = { (name: String) -> Int in
        if case .integer(let number)? = found[name] { Int(number) } else { 0 }
      }
      (bots, known, tasks) = (count("bots"), count("known"), count("tasks"))
      (routines, conversations) = (count("routines"), count("conversations"))
      notRead = count("notRead")
    }
    guard case .array(let items)? = fields["items"] else { return }
    skipped = items.enumerated().compactMap { index, item in
      guard case .object(let item) = item, item["outcome"] == .string("skipped"),
        case .string(let source)? = item["source"], case .string(let reason)? = item["reason"]
      else { return nil }
      return Skipped(id: index, source: source, reason: reason)
    }
  }

  var isEmpty: Bool { [bots, known, tasks, routines, conversations].allSatisfy { $0 == 0 } }
}

/// Why the Mac could not go through it.
struct ImportFailure: Error, Equatable {
  let reason: String?
  init(reason: String?) { self.reason = reason }
  init(_ report: JSONValue) {
    guard case .object(let fields) = report else {
      self.reason = nil
      return
    }
    if case .object(let details)? = fields["details"], case .string(let reason)? = details["reason"]
    {
      self.reason = reason
    } else {
      reason = nil
    }
  }
  /// The app was given the folder by the owner, and the Mac was not. So the app sends what is in it.
  var asksForCopy: Bool { ["closed", "no_folder", "not_yours"].contains(reason) }
}

import Foundation
import Observation
import XinuCards
import XinuProtocol
import XinuSync

/// One of the owner's files while it is edited. What the owner writes stays until it is saved or put away by the owner.
@MainActor @Observable
final class HomeFileModel {
  /// Somebody else changed it in the meantime.
  struct Conflict: Equatable {
    /// Nil when the file is gone.
    let theirs: String?
    let commit: String
  }

  let path: String
  private(set) var file: HomeFile?
  private(set) var draft = ""
  /// What the plain data in the draft says.
  private(set) var values: JSONObject = [:]
  private(set) var conflict: Conflict?
  /// Why there is nothing to show.
  private(set) var problem: String?
  private(set) var isBusy = false
  private(set) var isSaved = false
  /// The change of the rules that the last save left to sign.
  private(set) var waits: ProposalId?
  @ObservationIgnored private let workspace: Workspace
  @ObservationIgnored private let stage: Stage
  @ObservationIgnored private var generation = 0
  private var needsResave = false

  init(_ path: String, workspace: Workspace, stage: Stage) {
    self.path = path
    self.workspace = workspace
    self.stage = stage
  }

  var isChanged: Bool { file.map { $0.text != draft || needsResave } ?? false }

  /// Choosing a picture can restore its bytes even when the file already names it.
  func setNeedsResave(_ needed: Bool) {
    guard file != nil, needsResave != needed else { return }
    // A read already in flight cannot tell from the text that the owner made a choice.
    generation += 1
    needsResave = needed
    isSaved = false
  }

  /// What stands below the plain data, without the line break at its end.
  var body: String {
    get {
      let body = isData ? "" : HeadedText(draft).body
      return body.hasSuffix("\n") ? String(body.dropLast()) : body
    }
    set {
      guard newValue != body, !isData else { return }
      var text = HeadedText(draft)
      text.body = newValue.isEmpty ? "" : newValue + "\n"
      draft = text.text
      isSaved = false
    }
  }

  private var isData: Bool { path.hasSuffix(".yaml") }

  /// As the daemon counts: in code points, and of a voice card only what stands below its head.
  var count: Int {
    path.hasSuffix("/CARD.md")
      ? body.trimmingCharacters(in: .whitespacesAndNewlines).unicodeScalars.count
      : draft.unicodeScalars.count
  }
  var isTooLong: Bool { file?.cap.map { count > $0 } ?? false }

  func value(_ name: String...) -> JSONValue? {
    var value = JSONValue.object(values)
    for part in name {
      guard case .object(let fields) = value, let next = fields[part] else { return nil }
      value = next
    }
    return value
  }

  /// Changes one value and leaves every other line as it is. Nil takes it away.
  func set(_ name: [String], to value: JSONValue?) {
    guard file != nil else { return }
    if isData {
      draft = PlainData.with(name, value, in: draft, values: values)
    } else {
      var text = HeadedText(draft)
      text.head = PlainData.with(name, value, in: text.head ?? "", values: values)
      draft = text.text
    }
    values = PlainData.with(name, value, in: values)
    isSaved = false
  }

  /// What the owner has written stays: the save then finds out that the file moved on.
  func read() async {
    guard !isChanged, !isBusy else { return }
    await load()
  }

  private func load() async {
    generation += 1
    let request = generation
    let original = draft
    do {
      let now = try await workspace.homeFile(path)
      guard request == generation, draft == original, !isBusy, !Task.isCancelled else { return }
      take(now)
      conflict = nil
    } catch is CancellationError {} catch {
      guard request == generation, draft == original, !isBusy, !Task.isCancelled else { return }
      problem = Words.problem(error)
    }
  }

  private func take(_ now: HomeFile) {
    file = now
    draft = now.text
    needsResave = false
    values = if case .object(let fields)? = now.data { fields } else { [:] }
    problem = nil
  }

  @discardableResult
  func save() async -> Bool { await save(over: file?.commit ?? "") }

  /// The owner has seen what the file says now, and wants their own words in its place.
  func keepMine() async {
    guard let conflict else { return }
    await save(over: conflict.commit)
  }

  func takeTheirs() async {
    guard conflict != nil, !isBusy else { return }
    await load()
  }

  /// Back to what the file says.
  func putAway() {
    generation += 1
    if let file { take(file) }
    conflict = nil
  }

  @discardableResult
  private func save(over base: String) async -> Bool {
    guard let file, !isBusy, !isTooLong else { return false }
    generation += 1
    isBusy = true
    defer { isBusy = false }
    do {
      let text = draft
      let commit: String?
      switch try await workspace.save(path, text, over: base) {
      case .conflict(let theirs, let now):
        conflict = Conflict(theirs: theirs, commit: now)
        return false
      case .saved(let new): (waits, commit) = (nil, new)
      case .waits(let change, let new): (waits, commit) = (change, new)
      }
      conflict = nil
      needsResave = false
      isSaved = true
      // What was written while it was on its way is not saved, and stays.
      let now = try? await workspace.homeFile(path)
      if draft == text, let now {
        take(now)
      } else {
        self.file =
          now ?? HomeFile(path: path, text: text, commit: commit ?? file.commit, cap: file.cap)
      }
      return true
    } catch {
      stage.problem = Words.problem(error)
      return false
    }
  }
}

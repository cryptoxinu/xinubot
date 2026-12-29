import Foundation
import Observation
import XinuCards
import XinuProtocol
import XinuSync

/// Another device of the owner on its way out, and what it leaves at work (R-578).
@MainActor @Observable
final class DeviceRemoval: Identifiable {
  enum Why { case lost, unused }

  let device: DeviceRecord
  private(set) var isOver = false
  /// Nil until the Mac has said it.
  private(set) var work: [DeviceWork]?
  /// So many things in the vault can be seen on it alone. Nil while it is not known.
  private(set) var onlyThere: Int?
  /// The Mac was asked and did not say it.
  var isNotCounted: Bool { wasAsked && onlyThere == nil }
  private var wasAsked = false
  private(set) var why: Why?
  private(set) var stopsWork = false
  private(set) var isBusy = false
  private(set) var problem: String?
  private let workspace: Workspace

  init(_ device: DeviceRecord, workspace: Workspace) {
    self.device = device
    self.workspace = workspace
    if isHelper { why = .unused }
  }

  /// It began nothing, reads nothing and has nothing in the vault, so there is nothing to ask before it goes.
  var isHelper: Bool { device.kind == .node }

  nonisolated var id: DeviceId { device.id }
  var canRemove: Bool { why != nil && !isBusy && workspace.link.isLive }
  /// Also when nothing was seen of it: until it is out it can begin something.
  var asksOfWork: Bool { why != nil }

  /// What becomes of the work without the tick below it. Nil with the tick, which says it by itself.
  var fate: String? {
    let isOne = work?.isEmpty != false
    guard why != nil else { return "Say first why it goes. Then you can also stop this." }
    if stopsWork { return nil }
    return isOne
      ? "It goes on, but asks you first. Nothing that lets bots work without asking counts for it any more."
      : "These go on, but ask you first. Nothing that lets bots work without asking counts for them any more."
  }

  func load() async {
    // What it leaves is not needed to take its trust: without the answer the page says that it does not know.
    let answer: DeviceWorkAnswer? = try? await workspace.load("/devices/\(device.id)/work")
    if let answer { (work, onlyThere) = (answer.work, answer.vault) }
    wasAsked = true
  }

  /// Whoever holds a lost device may have begun it, so then it ends unless the owner says otherwise.
  func say(_ why: Why) {
    guard !isBusy else { return }
    self.why = why
    stopsWork = why == .lost
  }

  /// What is on its way to the Mac is what the page shows, so nothing changes until the answer is there.
  func toggleWork() {
    guard !isBusy else { return }
    stopsWork.toggle()
  }

  func remove() async {
    guard !isBusy, !isOver, why != nil else { return }
    isBusy = true
    defer { isBusy = false }
    problem = nil
    do {
      try await workspace.remove(
        device: device.id, stopping: stopsWork, lost: why == .lost)
      isOver = true
    } catch { problem = Words.problem(error) }
  }
}

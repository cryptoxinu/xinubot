import Foundation
import Observation
import XinuCards
import XinuProtocol
import XinuSync

/// It is out, and what it began goes on.
struct StillAtWork: Error {
  static let words =
    "It is out, but what it began could not be stopped. It goes on, and asks you first."
}

/// Another device of the owner on its way out, and what it leaves at work (R-578).
@MainActor @Observable
final class DeviceRemoval: Identifiable {
  enum Why { case lost, unused }
  enum Step: Equatable { case asks, leftWork, isOver }

  let device: DeviceRecord
  private(set) var step = Step.asks
  /// Nil until the Mac has said it.
  private(set) var work: [DeviceWork]?
  private(set) var why: Why?
  private(set) var stopsWork = false
  private(set) var isBusy = false
  private(set) var problem: String?
  private let workspace: Workspace

  init(_ device: DeviceRecord, workspace: Workspace) {
    self.device = device
    self.workspace = workspace
  }

  nonisolated var id: DeviceId { device.id }
  var canRemove: Bool { why != nil && !isBusy && workspace.link.isLive }

  func load() async {
    guard step == .asks else { return }
    // What it leaves is not needed to take its trust: without the answer the page says that it does not know.
    let answer: DeviceWorkAnswer? = try? await workspace.load("/devices/\(device.id)/work")
    if let answer { work = answer.work }
  }

  /// Whoever holds a lost device may have begun it, so then it ends unless the owner says otherwise.
  func say(_ why: Why) {
    self.why = why
    stopsWork = why == .lost
  }

  func toggleWork() { stopsWork.toggle() }

  /// The trust goes first. What it began can be stopped once more when only that failed.
  func remove() async {
    guard !isBusy, step == .leftWork || why != nil else { return }
    isBusy = true
    defer { isBusy = false }
    problem = nil
    do {
      if step == .asks {
        try await workspace.remove(device: device.id)
        guard stopsWork else {
          step = .isOver
          return
        }
        step = .leftWork
      }
      try await workspace.stopWork(of: device.id)
      step = .isOver
    } catch {
      problem = step == .leftWork ? StillAtWork.words : Words.problem(error)
    }
  }

  func leaveWork() { step = .isOver }
}

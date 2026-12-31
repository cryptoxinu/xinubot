import Foundation
import Observation
import XinuCards
import XinuProtocol
import XinuStore
import XinuSync

/// The copy that a person takes along from the computer of somebody else (R-252): the newest whole backup, sealed as it
/// is. Each file is read back in the place that was picked, and only then the computer hears that there is a copy.
@MainActor @Observable
final class CopyModel {
  enum Step: Equatable {
    case idle
    /// A last backup is made first, so that nothing of today is missing.
    case saving
    case copying(done: Int, of: Int)
    /// `isOnlyHere`: the place is on this device and on no other.
    case kept(set: String, isOnlyHere: Bool)
  }

  /// What it needs of the computer.
  struct Source {
    let status: @MainActor () async throws -> BackupStatus
    let begin: @MainActor () async throws -> Void
    let files: @MainActor () async throws -> RelayAnswer
    let carry: @MainActor (RelayFile, URL) async throws -> Void
    let carried: @MainActor (String, Int) async throws -> Void
  }

  private(set) var step: Step = .idle
  private(set) var problem: String?
  @ObservationIgnored private let source: Source
  @ObservationIgnored private let clock: any Clock<Duration>
  /// The folder that it makes in the place that was picked.
  nonisolated static let folder = "Xinu Bot backup"
  private static let look: Duration = .seconds(5)
  /// A backup of everything can take long. After this the page says so and nothing is lost.
  private static let looks = 720

  init(_ source: Source, clock: any Clock<Duration> = ContinuousClock()) {
    self.source = source
    self.clock = clock
  }

  convenience init(_ workspace: Workspace) {
    self.init(
      Source(
        status: { try await workspace.load("/backup") },
        begin: {
          _ = try await workspace.now(Mutation(kind: .other, route: "POST /backup/run"))
        },
        files: { try await workspace.carriable() },
        carry: { try await workspace.carry($0, into: $1) },
        carried: { try await workspace.carried($0, files: $1) }))
  }

  var isBusy: Bool {
    switch step {
    case .saving, .copying: true
    case .idle, .kept: false
    }
  }
  /// The backup that lies whole in the place that was picked.
  var set: String? { if case .kept(let set, _) = step { set } else { nil } }

  func take(into picked: URL) async {
    guard !isBusy else { return }
    problem = nil
    step = .saving
    let isOpen = picked.startAccessingSecurityScopedResource()
    defer { if isOpen { picked.stopAccessingSecurityScopedResource() } }
    do {
      try await save()
      let answer = try await source.files()
      guard let set = answer.set, !answer.files.isEmpty else { throw Trouble.none }
      let folder = picked.appending(path: Self.folder, directoryHint: .isDirectory)
      for (index, file) in answer.files.enumerated() {
        step = .copying(done: index, of: answer.files.count)
        try await source.carry(file, folder)
      }
      try await source.carried(set, answer.files.count)
      step = .kept(set: set, isOnlyHere: Self.isOnlyHere(folder))
    } catch {
      step = .idle
      problem = Self.words(error)
    }
  }

  private func save() async throws {
    if try await source.status().state != Self.running { try await source.begin() }
    for _ in 0..<Self.looks {
      try await clock.sleep(for: Self.look)
      let status = try await source.status()
      if status.state == Self.running { continue }
      guard Self.good.contains(status.state) else { throw Trouble.notSaved(status.state) }
      return
    }
    throw Trouble.slow
  }
  private static let running = "running"
  private static let good: Set<String> = ["ok", "prune_pending"]

  enum Trouble: Error, Equatable {
    case none, slow
    case notSaved(String)
  }

  /// Nothing says of a place that is neither in a cloud nor on another disk that it outlives this device.
  private static func isOnlyHere(_ folder: URL) -> Bool {
    let known = try? folder.resourceValues(forKeys: [.isUbiquitousItemKey, .volumeIsInternalKey])
    return known?.isUbiquitousItem != true && known?.volumeIsInternal != false
  }

  static func words(_ error: any Error) -> String {
    switch error {
    case Trouble.none: "There is no whole backup yet, so there is nothing to take along."
    case Trouble.slow: "The backup takes longer than an hour. Come back when it is done."
    case Trouble.notSaved("not_configured"):
      "There is no backup yet. It needs your recovery key, and a place that the one who runs the computer provides."
    case Trouble.notSaved("destination_missing"):
      "The place for the backups is not there. Ask the one who runs the computer."
    case Trouble.notSaved("destination_full"):
      "The place for the backups is full. Ask the one who runs the computer."
    case Trouble.notSaved:
      "The last backup did not work, so the copy would not be whole. Try again."
    default: Words.problem(error)
    }
  }
}

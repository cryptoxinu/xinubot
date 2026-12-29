import Foundation

/// How far a change of the build came, for whoever looks after a power cut (R-254). It stands beside the builds.
public struct Journal: Codable, Sendable, Equatable {
  public enum Step: String, Codable, Sendable { case ready, stopped, placed, healthy, back }
  public var op: String
  /// The versions. `from` is nil for the first one.
  public var from: String?
  public var to: String
  public var step: Step
  /// One that was stopped before stays stopped after.
  public var ranBefore: Bool
  /// When this step was written.
  public var at: Int
  /// The `off` that `place` itself has set, as the build did not say that it runs. The way back takes that one away, and no
  /// other: whoever was stopped by the operator or the warden stays stopped.
  public var offAt: Int?
  /// A way back: `to` is the older build and `from` the one that it leaves, from the first step on. `at` is when it began.
  public var isBack: Bool?
  /// The way back has started again what ran before, or has seen that it stays down. Until then a second one finishes it.
  public var isSettled: Bool?

  static func path(_ paths: HostPaths, _ generation: Int) -> String {
    "\(paths.releases(generation))/journal.json"
  }
  public static func read(_ paths: HostPaths, _ generation: Int) -> Journal? {
    FileManager.default.contents(atPath: path(paths, generation))
      .flatMap { try? JSONDecoder().decode(Journal.self, from: $0) }
  }
  func write(_ paths: HostPaths, _ generation: Int) throws {
    // The helper reads it: after a way back it puts its snapshot back.
    try RootFile.write(json(self), to: Self.path(paths, generation), mode: 0o644)
  }

  /// What the helper of this installation does at a start, by the build it is of.
  public enum AtStart: Sendable, Equatable {
    case nothing
    /// The operator went back from this build: its snapshot takes the place of a store that the newer one has changed, and it
    /// starts paused.
    case putSnapshotBack(from: String, at: Int)
  }
  public static func atStart(_ journal: Journal?, version: String) -> AtStart {
    // One that was broken off counts too: the older build may run by then, and has to find its own data.
    guard let journal, journal.step == .back || journal.isBack == true, journal.to == version,
      let from = journal.from
    else { return .nothing }
    return .putSnapshotBack(from: from, at: journal.at)
  }
}

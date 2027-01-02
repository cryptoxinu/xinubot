import Foundation
import HelperCore
import XinuProtocol

/// Changes the build of this app when the desk has the owner's word, and judges a build that was just put in place.
public struct BuildSwitch: Sendable {
  static let glance: Double = 1
  static let seldom: Double = 10
  static let longest: Double = 15 * 60
  /// How long a build that is back may be silent.
  static let restoreLasts: Double = 30 * 60
  static let mostTries = 12
  /// The row of the daemon that says how the parts of a new build are.
  static let row = "update"

  /// Whether a good build can be left for the one before.
  public enum WayBack: Sendable {
    case none
    /// Nothing is lost with it.
    case free
    /// The one before cannot read the data of now, so the owner loses what came since the update.
    case costsData

    /// `update/kept.json`, which the daemon keeps while there is a way back.
    public init(_ file: URL) {
      guard let data = try? Data(contentsOf: file) else {
        self = .none
        return
      }
      // Whoever does not know what it costs takes the dear way last.
      self =
        (try? JSONDecoder().decode(Kept.self, from: data))?.newSchema == false ? .free : .costsData
    }
    private struct Kept: Decodable { let newSchema: Bool }
  }

  private let core: HostCore
  private let placer: any Placing
  private let clock: any HostClock
  private let version: String
  /// What the daemon says about the build before.
  private let wayBack: @Sendable () -> WayBack
  private let leave: @Sendable () async -> Void

  public init(
    core: HostCore, placer: any Placing, clock: any HostClock, version: String,
    wayBack: @escaping @Sendable () -> WayBack, leave: @escaping @Sendable () async -> Void
  ) {
    self.core = core
    self.placer = placer
    self.clock = clock
    self.version = version
    self.wayBack = wayBack
    self.leave = leave
  }

  public func make(_ change: UpdateDesk.Change) async {
    _ = await changes {
      switch change {
      case .place(let digest, let until):
        // The daemon has ended meanwhile, and the Mac may have slept in that time.
        try UpdateDesk.stillNight(until, clock)
        try await placer.place(digest)
      case .back(let version): try await placer.back(to: version)
      case .again(let version): try await placer.again(version)
      }
    }
  }

  /// The daemon ends in order, then its files change, then this app ends: the other build is started from outside. When
  /// nothing was changed the daemon comes back. Files do not change under a daemon that would not end, nor in the middle of
  /// a restore, and no restore begins meanwhile.
  private func changes(_ change: @Sendable () async throws -> Void) async -> Bool {
    let isMade = try? await core.supervisor.whileHeld {
      guard core.mayChangeBuild, await core.machineEnded(), core.mayChangeBuild else {
        throw PlaceFault.running
      }
      try await change()
      await leave()
    }
    if isMade != true { await core.supervisor.start() }
    return isMade == true
  }

  /// Xinu Host ends because somebody quits it: until it is there again no time counts against this build. One that nobody
  /// awaits, or that has just made way for another, is not heard.
  public func rests() async { try? await placer.rests(version) }

  enum Verdict: Equatable { case good, alive, failed, open }

  static func verdict(_ view: HostView) -> Verdict {
    switch view.state {
    case .serving:
      switch view.status?.components?.first(where: { $0.component == row })?.state {
      case "ok": .good
      // The bots work on it, but not yet for long enough. Or it needs the owner's word for the data.
      case "trial", "waits_for_owner": .alive
      case "failed": .failed
      default: .open
      }
    // It fell too often, or it is not what was signed.
    case .down, .notOurs: .failed
    // A restore stands still, which says nothing about the build (BR-10).
    case .waitsForOwner: .alive
    // The time runs elsewhere, and somebody else goes back when it is over.
    default: .open
    }
  }

  /// Says how this build is for as long as somebody asks: while it is new, while it is back, and also after it was good,
  /// as long as there is one to go back to. For any other build it ends at once.
  public func judge() async {
    var (quiet, tries, missing) = (0.0, 0, 0)
    while !Task.isCancelled {
      var pause = Self.glance
      do {
        let now = try await placer.placement()
        missing = 0
        let isAwaited = now.awaits == version
        // `previous` is named only while the build that was good lies in place, also when another one lies ready or was
        // not put in place. That is this one, whatever `to` names.
        let isKept =
          [.good, .staged].contains(now.state) && now.previous != nil && now.previous != version
        guard isAwaited || isKept || now.state == .placing || now.state == .staged else { return }
        if isAwaited || isKept {
          let view = await core.look()
          // In a restore nothing that the daemon does counts against the build, and neither does the time.
          let verdict = core.mayChangeBuild ? Self.verdict(view) : .alive
          quiet = verdict == .open ? quiet + Self.glance : 0
          switch verdict {
          case .good where isAwaited: try await placer.good(version)
          case .alive where isAwaited: try await placer.alive(version)
          // The data comes back out of its copy, which takes as long as it takes.
          case .open where now.state == .returned && quiet < Self.restoreLasts:
            try await placer.alive(version)
          case .failed:
            // In a rescue it stays, and says what is wrong. The other one is tried again from outside.
            guard now.state != .rescue else { break }
            if !isAwaited, await !isWorthIt() { break }
            if await makesWay(after: tries) { return }
            tries += 1
          default: break
          }
        }
        if !isAwaited { pause = Self.seldom }
      } catch PlaceFault.updaterMissing {
        // Nobody has installed it, or it is just being started again.
        missing += 1
        if missing == Self.mostTries { return }
        pause = Self.seldom
      } catch {
        // It did not answer, and is asked again.
      }
      guard (try? await clock.sleep(seconds: pause)) != nil else { return }
    }
  }

  /// Whether a build that was good is left. A way back that costs the owner data is the last step and never the first
  /// (R-542): what made it fall may be over after the ten minutes in which it only said what was wrong.
  private func isWorthIt() async -> Bool {
    switch wayBack() {
    case .none: false
    case .free: true
    case .costsData:
      await core.supervisor.condition == .notOurs ? true : await core.supervisor.rescues > 1
    }
  }

  /// This build ends for the other one. When nobody puts that in its place this one goes on, and is given longer each time.
  private func makesWay(after tries: Int) async -> Bool {
    if await changes({ try await placer.failed(version, .notGood) }) { return true }
    _ = try? await clock.sleep(
      seconds: min(Self.seldom * Double(1 << min(tries, 10)), Self.longest))
    return false
  }
}

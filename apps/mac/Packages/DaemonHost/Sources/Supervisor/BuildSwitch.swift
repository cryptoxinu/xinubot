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

  private let core: HostCore
  private let placer: any Placing
  private let clock: any HostClock
  private let version: String
  /// Whether the daemon still has what the build before needs.
  private let hasWayBack: @Sendable () -> Bool
  private let leave: @Sendable () async -> Void

  public init(
    core: HostCore, placer: any Placing, clock: any HostClock, version: String,
    hasWayBack: @escaping @Sendable () -> Bool, leave: @escaping @Sendable () async -> Void
  ) {
    self.core = core
    self.placer = placer
    self.clock = clock
    self.version = version
    self.hasWayBack = hasWayBack
    self.leave = leave
  }

  /// The daemon ends in order, then its files change, then this app ends: the other build is started from outside. When
  /// nothing was changed the daemon comes back.
  public func make(_ change: UpdateDesk.Change) async {
    await core.supervisor.stop()
    // Its files do not change under a daemon that would not end.
    guard await core.supervisor.condition == .stopped else { return }
    do {
      switch change {
      case .place(let digest): try await placer.place(digest)
      case .back(let version): try await placer.back(to: version)
      }
    } catch {
      return await core.supervisor.start()
    }
    await leave()
  }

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
        let isKept = now.state == .good && now.to == version && now.previous != nil
        guard isAwaited || isKept || now.state == .placing || now.state == .staged else { return }
        if isAwaited || isKept {
          let verdict = Self.verdict(await core.look())
          quiet = verdict == .open ? quiet + Self.glance : 0
          switch verdict {
          case .good where isAwaited: try await placer.good(version)
          case .alive where isAwaited: try await placer.alive(version)
          // The data comes back out of its copy, which takes as long as it takes.
          case .open where now.state == .returned && quiet < Self.restoreLasts:
            try await placer.alive(version)
          // In a rescue it stays, and says what is wrong. The other one is tried again from outside.
          case .failed where now.state != .rescue && (isAwaited || hasWayBack()):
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

  /// This build ends for the other one. When nobody puts that in its place this one goes on, and is given longer each time.
  private func makesWay(after tries: Int) async -> Bool {
    await core.supervisor.stop()
    if (try? await placer.failed(version, .notGood)) != nil {
      await leave()
      return true
    }
    await core.supervisor.start()
    _ = try? await clock.sleep(
      seconds: min(Self.seldom * Double(1 << min(tries, 10)), Self.longest))
    return false
  }
}

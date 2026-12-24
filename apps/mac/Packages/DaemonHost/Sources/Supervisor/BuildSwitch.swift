import Foundation
import HelperCore
import XinuProtocol

/// Changes the build of this app when the desk has the owner's word, and judges a build that was just put in place.
public struct BuildSwitch: Sendable {
  static let glance: Double = 1
  /// The row of the daemon that says how the parts of a new build are.
  static let row = "update"

  private let core: HostCore
  private let placer: any Placing
  private let clock: any HostClock
  private let version: String
  private let leave: @Sendable () async -> Void

  public init(
    core: HostCore, placer: any Placing, clock: any HostClock, version: String,
    leave: @escaping @Sendable () async -> Void
  ) {
    self.core = core
    self.placer = placer
    self.clock = clock
    self.version = version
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

  enum Verdict: Equatable { case good, failed, open }

  static func verdict(_ view: HostView) -> Verdict {
    switch view.state {
    case .serving:
      switch view.status?.components?.first(where: { $0.component == row })?.state {
      case "ok": .good
      case "failed": .failed
      default: .open
      }
    // It fell too often, or it is not what was signed.
    case .down, .notOurs: .failed
    // The time runs elsewhere, and somebody else goes back when it is over.
    default: .open
    }
  }

  /// Until it is known how this build is. For one that was not just put in place it ends at once.
  public func judge() async {
    while !Task.isCancelled {
      do {
        let now = try await placer.placement()
        guard now.state == .watching, now.to == version else { return }
        switch Self.verdict(await core.look()) {
        case .good: return try await placer.good(version)
        case .failed:
          await core.supervisor.stop()
          try await placer.failed(version, .notGood)
          return await leave()
        case .open: break
        }
      } catch PlaceFault.updaterMissing {
        return
      } catch {
        // It did not answer, and is asked again.
      }
      guard (try? await clock.sleep(seconds: Self.glance)) != nil else { return }
    }
  }
}

import Foundation
import Observation
import XinuPlatform
import XinuProtocol
import XinuSecurity

/// The Mac that this device belonged to, while a restored one takes its place (L34 rule 32) and for some time after it.
/// Two that work at once would do things twice, so the owner is told when the earlier one still answers with its key.
public enum EarlierMac: Sendable, Equatable {
  /// It did not answer, or was not asked.
  case quiet
  case answers, pausing, paused
  /// It said no.
  case notPaused
  /// No word came back. It may be paused, and then one more order changes nothing.
  case unsure
  /// Xinu Bot did not come up there, or an update waits for the owner's word: it says so and does nothing. It can come up
  /// again, so it is still to be paused.
  case down

  /// It answers and is not paused, so the owner can do something about it.
  public var isUnpaused: Bool { [.answers, .pausing, .notPaused, .unsure, .down].contains(self) }
  var takesPause: Bool { isUnpaused && self != .pausing }

  /// What is known of it when no yes came back.
  static func after(_ error: any Error) -> EarlierMac {
    guard case DaemonError.refused(let body) = error else { return .unsure }
    return body.isWaitingForUpdate ? .down : .notPaused
  }
}

extension Daemon {
  /// Whether it is there and owns its key.
  func isThere() async -> Bool {
    do {
      _ = try await hello()
      return true
    } catch DaemonError.tooOld { return true } catch { return false }
  }

  /// Each tap is an order of its own. To an id that it knows the Mac gives its first answer again and does nothing, also
  /// when somebody has let it go on since. Whatever is no yes throws.
  func pauseEverything() async throws {
    let order: JSONObject = ["clientOpId": .string(UUID().uuidString.lowercased())]
    let answer: JSONObject = try await call("POST", "/pause", order)
    guard answer["paused"] == .bool(true) else { throw DaemonError.unreadable }
  }
}

/// Asks the earlier Mac at each opening of the app whether it still works, until the owner has paused it or said that
/// it may go on. It can have been off, or out of reach, when the restored one took over.
@MainActor @Observable
public final class EarlierMacWatch {
  /// Whoever has not turned the earlier Mac on for so long will hardly do it.
  static let limit: Millis = 30 * 24 * 60 * 60 * 1000

  public private(set) var state = EarlierMac.quiet
  @ObservationIgnored private let daemon: Daemon
  /// Nothing more is to be asked, and what was kept for it goes.
  @ObservationIgnored private let onEnd: @MainActor () -> Void
  @ObservationIgnored private var isOver = false

  init(daemon: Daemon, onEnd: @escaping @MainActor () -> Void) {
    self.daemon = daemon
    self.onEnd = onEnd
  }

  func look() async {
    guard !isOver, state == .quiet, await daemon.isThere(), !isOver, state == .quiet
    else { return }
    state = .answers
  }

  public func pause() async {
    guard !isOver, state.takesPause else { return }
    state = .pausing
    do {
      try await daemon.pauseEverything()
      state = .paused
      end()
    } catch { state = .after(error) }
  }

  /// The owner knows of it and lets it work.
  public func leaveOn() {
    state = .quiet
    end()
  }

  private func end() {
    guard !isOver else { return }
    isOver = true
    onEnd()
    close()
  }

  func close() { daemon.transport.close() }
}

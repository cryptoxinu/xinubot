import Foundation
import HelperCore
import Observation
import XinuSigning

public typealias RecoveryKey = XinuSigning.RecoveryKey

/// The key while somebody types it. It goes when it was used, when the window is left and after ten minutes.
@MainActor @Observable
final class KeyForm {
  nonisolated static let life: Double = 600

  var typed = "" { didSet { if typed != oldValue { changed() } } }
  @ObservationIgnored private let clock: any HostClock
  @ObservationIgnored private var ending: Task<Void, Never>?

  init(clock: any HostClock) { self.clock = clock }

  /// How many letters are still missing.
  var missing: Int { max(0, RecoveryKey.groupCount * 4 - RecoveryKey.plain(typed).count) }
  var isComplete: Bool { missing == 0 }

  /// A wrong key stays, so that one letter can be mended.
  @discardableResult
  func check(under fingerprint: String) throws -> KeyBundle { try key(under: fingerprint).bundle }
  func key(under fingerprint: String) throws -> (bundle: KeyBundle, paper: RecoveryKey) {
    let paper = try RecoveryKey(typed: typed)
    let bundle = try paper.derive()
    guard bundle.fingerprint == fingerprint else { throw RecoveryKey.Fault.other }
    return (bundle, paper)
  }
  /// A right one goes at once.
  func take(under fingerprint: String) throws -> KeyBundle {
    let derived = try check(under: fingerprint)
    clear()
    return derived
  }

  func clear() {
    ending?.cancel()
    ending = nil
    typed = ""
  }

  private func changed() {
    guard !typed.isEmpty, ending == nil else { return }
    let clock = clock
    ending = Task { [weak self] in
      guard (try? await clock.sleep(seconds: Self.life)) != nil else { return }
      self?.clear()
    }
  }
}

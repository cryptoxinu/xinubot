import XinuCards
import XinuSync

/// When the system wakes the app, the days of Apple Health go to the owner's host, if they are switched on. A phone that
/// is locked cannot read them, and sends them at the next wake.
enum SendHealthDays: WakeWork {
  static let id = "health_days"
  static func run(_ workspace: Workspace) async throws { await workspace.healthDays.sendNow() }
}

import AlarmKit
import Foundation

/// What the system says of the alarms of this app, to the app and to its notice extension.
enum AlarmList {
  /// Nil when it does not say, so that nobody takes a list that could not be read for an empty one. Apple does not write
  /// whether an extension may ask, and it may hear there that the owner was never asked.
  static func standing() -> Set<UUID>? {
    guard AlarmManager.shared.authorizationState == .authorized else { return nil }
    return (try? AlarmManager.shared.alarms).map { Set($0.map(\.id)) }
  }
}

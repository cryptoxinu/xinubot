import SwiftUI

/// The system's own way to take in a new device over Bluetooth (L92f). Only the iPhone has it, and only in a build that was
/// made for it.
@MainActor
public protocol NewDevices: Sendable {
  /// Shows the pages of the system and comes back when they are closed. `add` gets the code with which the server joins, and
  /// says whether it did.
  func take(_ add: @escaping @MainActor (String) async -> Bool) async throws
}

extension EnvironmentValues {
  /// Nil where a new device is added with the code on it, or in the app of its maker first.
  @Entry public var newDevices: (any NewDevices)?
}

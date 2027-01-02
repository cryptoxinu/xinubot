import Foundation

/// Carries the tap on "Take over" from the lock screen into the app. The system can start the app for it, so a tap that
/// comes before the app listens waits here.
@MainActor
public final class TakenCall {
  public static let shared = TakenCall()

  private var waits: String?
  private var hears: (@MainActor (String) -> Void)?

  public init() {}

  public func take(_ call: String) {
    if let hears { hears(call) } else { waits = call }
  }

  public func listen(_ hears: @escaping @MainActor (String) -> Void) {
    self.hears = hears
    guard let waits else { return }
    self.waits = nil
    hears(waits)
  }
}

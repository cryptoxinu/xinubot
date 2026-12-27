import CoreLocation
import XinuPlatform

/// Finds the place of this phone once. The system asks the owner the first time, and nothing here goes on when the answer
/// is there: no place is kept, and none is looked for behind the owner's back.
struct PhoneWhereabouts: Whereabouts {
  /// The Mac waits for 20 seconds.
  private static let limit: Duration = .seconds(17)
  /// In metres.
  private static let near: CLLocationAccuracy = 200
  /// The system may begin with a place that it found earlier.
  private static let fresh: TimeInterval = 60

  func now() async -> Here? {
    let session = CLServiceSession(authorization: .whenInUse)
    defer { session.invalidate() }
    let looking = Task { await Self.look() }
    let clock = Task {
      try await Task.sleep(for: Self.limit)
      looking.cancel()
    }
    defer { clock.cancel() }
    return await looking.value
  }

  /// The first place that is good enough, or the last one when the time is over.
  private static func look() async -> Here? {
    var last: Here?
    do {
      for try await update in CLLocationUpdate.liveUpdates() {
        let isRefused =
          update.authorizationDenied || update.authorizationDeniedGlobally
          || update.authorizationRestricted
        if isRefused { return nil }
        if Task.isCancelled { break }
        guard let found = update.location, -found.timestamp.timeIntervalSinceNow < fresh else {
          continue
        }
        last = Here(lat: found.coordinate.latitude, lon: found.coordinate.longitude)
        // Whoever gives the app only a rough place gets no better one by waiting.
        if found.horizontalAccuracy <= near || update.accuracyLimited { break }
      }
    } catch {
      // The time is over, or the system gives no more. What was found until then counts.
      return last
    }
    return last
  }
}

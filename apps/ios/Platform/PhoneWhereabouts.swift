import CoreLocation
import UIKit
import XinuPlatform

/// Finds the place of this phone once. The system asks the owner before they sign for it, and nothing here goes on when
/// the answer is there: no place is kept, and none is looked for behind the owner's back.
@MainActor
final class PhoneWhereabouts: NSObject, Whereabouts {
  /// In metres.
  nonisolated private static let near: CLLocationAccuracy = 200
  /// The system may begin with a place that it found earlier.
  nonisolated private static let fresh: TimeInterval = 60

  private let manager = CLLocationManager()
  private var asking: [CheckedContinuation<Void, Never>] = []

  override init() {
    super.init()
    manager.delegate = self
  }

  var access: PlaceAccess {
    switch manager.authorizationStatus {
    case .notDetermined: .notAsked
    case .authorizedWhenInUse, .authorizedAlways: .allowed
    default: .refused
    }
  }

  func ask() async -> PlaceAccess {
    guard access == .notAsked else { return access }
    await withCheckedContinuation { continuation in
      asking.append(continuation)
      if asking.count == 1 { manager.requestWhenInUseAuthorization() }
    }
    return access
  }

  func openSettings() {
    guard let settings = URL(string: UIApplication.openSettingsURLString) else { return }
    UIApplication.shared.open(settings)
  }

  func now(within limit: Duration) async -> Here? {
    // Without it the session below would have the system ask in the middle of a question.
    guard access == .allowed else { return nil }
    let session = CLServiceSession(authorization: .whenInUse)
    defer { session.invalidate() }
    let looking = Task { await Self.look() }
    let clock = Task {
      try await Task.sleep(for: limit)
      looking.cancel()
    }
    defer { clock.cancel() }
    let found = await withTaskCancellationHandler {
      await looking.value
    } onCancel: {
      looking.cancel()
    }
    // The end of the time gives the last place. When nobody wants to know any more, there is none.
    return Task.isCancelled ? nil : found
  }

  /// The first place that is good enough, or the last one when the time is over.
  nonisolated private static func look() async -> Here? {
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
        last = Here(
          lat: found.coordinate.latitude, lon: found.coordinate.longitude,
          accuracy: found.horizontalAccuracy)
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

/// The system calls this on the thread that made the manager, which is the main one.
extension PhoneWhereabouts: CLLocationManagerDelegate {
  nonisolated func locationManagerDidChangeAuthorization(_ manager: CLLocationManager) {
    MainActor.assumeIsolated {
      // It is also told once at the start, when nobody has answered yet.
      guard access != .notAsked else { return }
      let waiting = asking
      asking = []
      for one in waiting { one.resume() }
    }
  }
}

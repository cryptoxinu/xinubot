import CoreLocation
import UIKit
import XinuPlatform

/// The system watches one place for this app, also when nobody has opened it. The app hears only that the owner came or
/// left, and never where they are.
@MainActor
final class PhoneRegion: NSObject, HomeRegion, CLLocationManagerDelegate {
  private static let name = "home"
  private static let whereabouts = PhoneWhereabouts()

  let news: AsyncStream<HomeNews>
  private let told: AsyncStream<HomeNews>.Continuation
  private let manager = CLLocationManager()
  /// The system lets one of this name be open at a time.
  private var monitor: Task<CLMonitor, Never>?
  private var listening: Task<Void, Never>?
  /// One change after the other.
  private var changing: Task<Void, Never>?
  /// While it lives the system goes on watching when the app is not in front.
  private var session: CLServiceSession?
  private var asking: [CheckedContinuation<Void, Never>] = []

  override init() {
    (news, told) = AsyncStream.makeStream()
    super.init()
    manager.delegate = self
  }

  var permission: HomePermission {
    let isPrecise = manager.accuracyAuthorization == .fullAccuracy
    return switch manager.authorizationStatus {
    case .notDetermined: .unasked
    case .authorizedWhenInUse: isPrecise ? .whileOpen : .rough
    case .authorizedAlways: isPrecise ? .always : .rough
    case .denied, .restricted: .refused
    @unknown default: .refused
    }
  }

  func ask() async -> HomePermission {
    if permission == .unasked {
      await withCheckedContinuation {
        asking.append($0)
        manager.requestWhenInUseAuthorization()
      }
    }
    // The system asks this a single time and says nothing when the owner leaves it as it is.
    if permission == .whileOpen { manager.requestAlwaysAuthorization() }
    return permission
  }

  func find() async -> Here? {
    // A rough place would call half a town home.
    guard manager.accuracyAuthorization == .fullAccuracy else { return nil }
    return await Self.whereabouts.now()
  }

  func watch(_ place: HomePlace?) {
    let before = changing
    if place == nil {
      session?.invalidate()
      session = nil
    } else if session == nil {
      session = CLServiceSession(authorization: .always)
    }
    changing = Task {
      await before?.value
      // Nobody ever watched, so there is nothing to end but what an earlier start of the app has left.
      let monitor = await opened()
      guard let place else { return await monitor.remove(Self.name) }
      let circle = CLMonitor.CircularGeographicCondition(
        center: CLLocationCoordinate2D(latitude: place.lat, longitude: place.lon),
        radius: place.radius)
      let old = await monitor.record(for: Self.name)?.condition
      let known = old as? CLMonitor.CircularGeographicCondition
      let isSame =
        known?.center.latitude == circle.center.latitude
        && known?.center.longitude == circle.center.longitude && known?.radius == circle.radius
      // To add it anew would forget on which side of it the owner was, and with that the next crossing.
      if !isSame { await monitor.add(circle, identifier: Self.name) }
    }
  }

  func awake(_ work: @MainActor () async -> Void) async {
    let time = Time()
    await work()
    time.end()
  }

  func openSettings() {
    guard let settings = URL(string: UIApplication.openSettingsURLString) else { return }
    UIApplication.shared.open(settings)
  }

  /// The time that the system gives the app behind the lock.
  @MainActor private final class Time {
    private var id = UIBackgroundTaskIdentifier.invalid

    init() {
      id = UIApplication.shared.beginBackgroundTask(withName: "home") { [weak self] in self?.end() }
    }
    func end() {
      guard id != .invalid else { return }
      UIApplication.shared.endBackgroundTask(id)
      id = .invalid
    }
  }

  private func opened() async -> CLMonitor {
    if let monitor { return await monitor.value }
    let new = Task { await CLMonitor(Self.name) }
    monitor = new
    let open = await new.value
    listening = Task { [told] in
      do {
        for try await event in await open.events where event.identifier == Self.name {
          switch event.state {
          case .satisfied: told.yield(.crossed(.home, at: event.date))
          case .unsatisfied: told.yield(.crossed(.away, at: event.date))
          // It has not found out yet, and says so as soon as it has. A lost permission comes by its own way.
          case .unknown, .unmonitored: continue
          @unknown default: continue
          }
        }
      } catch {
        // The system ended it. The next start of the app opens it anew.
        return
      }
    }
    return open
  }

  nonisolated func locationManagerDidChangeAuthorization(_ manager: CLLocationManager) {
    // The system calls on the thread that made the manager, and that is the main one.
    MainActor.assumeIsolated {
      let now = permission
      told.yield(.permission(now))
      guard now != .unasked else { return }
      for one in asking { one.resume() }
      asking = []
    }
  }
}

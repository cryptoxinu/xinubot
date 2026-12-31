#if os(iOS)
  import Foundation
  import CoreLocation
  import MapKit
  import Observation
  import OSLog
  import UserNotifications
  import XinuProtocol

  /// Apple monitors the region while the app is closed. Only an opaque occurrence key leaves the phone.
  @Observable @MainActor
  public final class PhoneBoundaries: NSObject, CLLocationManagerDelegate {
    public static let shared = PhoneBoundaries()
    @ObservationIgnored private lazy var location = CLLocationManager()
    private let center = UNUserNotificationCenter.current()
    private let defaults = UserDefaults.standard
    private let history = Crossings(.standard)
    public private(set) var asking: String?
    public var address = ""
    public private(set) var retry = false
    private var question: DayBoundary?
    private var prefix = ""
    private var busy = false
    private var presenting = Set<String>()
    public func resume() { location.delegate = self }
    public nonisolated func locationManager(
      _ manager: CLLocationManager, didEnterRegion region: CLRegion
    ) {
      let id = region.identifier
      Task { @MainActor in await self.crossed(id) }
    }
    public nonisolated func locationManager(
      _ manager: CLLocationManager, didExitRegion region: CLRegion
    ) {
      let id = region.identifier
      Task { @MainActor in await self.crossed(id) }
    }
    public func later() {
      if let question {
        defaults.set(Date.now.addingTimeInterval(86400), forKey: prefix + question.key)
      }
      cancel()
    }
    private func cancel() {
      retry = false
      asking = nil
      address = ""
      question = nil
    }
    public func confirm() async {
      guard let boundary = question else { return }
      let whereTo = address
      let device = prefix
      cancel()
      do { try await watch(boundary, at: whereTo, device: device) } catch {
        guard prefix == device, question == nil else { return }
        DayServices.log.error("Could not set this place reminder.")
        retry = true
        address = whereTo
        question = boundary
        asking = boundary.place
      }
    }
    private enum Problem: Error { case unclear }
    private func watch(_ boundary: DayBoundary, at address: String, device: String) async throws {
      guard let item = try await DayRound.place(address) else { throw Problem.unclear }
      guard prefix == device else { return }
      let id = prefix + boundary.key
      let region = CLCircularRegion(center: item.location.coordinate, radius: 150, identifier: id)
      region.notifyOnEntry = boundary.entering
      region.notifyOnExit = !boundary.entering
      guard location.authorizationStatus == .authorizedAlways else {
        if location.authorizationStatus == .authorizedWhenInUse {
          location.requestAlwaysAuthorization()
        }
        throw Problem.unclear
      }
      history.arm(id, until: boundary.until)
      location.startMonitoring(for: region)
    }
    private func stop(_ region: CLRegion) {
      history.remove(region.identifier)
      location.stopMonitoring(for: region)
    }
    private func shownIdentifiers() async -> Set<String> {
      await withCheckedContinuation { continuation in
        center.getDeliveredNotifications { notices in
          continuation.resume(returning: Set(notices.map { $0.request.identifier }))
        }
      }
    }
    private func crossed(_ id: String) async {
      guard id.hasPrefix("today:") else { return }
      let valid = history.fired(id, now: Int(Date.now.timeIntervalSince1970 * 1000))
      if let region = location.monitoredRegions.first(where: { $0.identifier == id }) {
        stop(region)
      }
      guard valid else { return }
      presenting.insert(id)
      defer { presenting.remove(id) }
      let content = UNMutableNotificationContent()
      content.title = "Xinu Bot"
      content.body = "You have a reminder for this place."
      content.sound = .default
      do {
        try await center.add(.init(identifier: id, content: content, trigger: nil))
        if await shownIdentifiers().contains(id) {
          history.delivered(id)
        }
      } catch {
        DayServices.log.error("The phone could not show a place reminder.")
      }
    }
    func exchange(with daemon: any DayReporting) async throws {
      guard !busy else { return }
      busy = true
      defer { busy = false }
      let device = "today:" + daemon.deviceId + ":"
      if prefix != device {
        cancel()
        prefix = device
      }
      resume()
      let shown = await shownIdentifiers()
      let seen = history.pending(for: device).filter { !presenting.contains($0) }
      for id in seen where shown.contains(id) { history.delivered(id) }
      let delivered = seen.filter { history.wasDelivered($0) }.map {
        String($0.dropFirst(device.count))
      }
      let crossed = seen.map { String($0.dropFirst(device.count)) }
      let orders = try await daemon.reportDay(DayReport(delivered: delivered, crossed: crossed))
      history.acknowledge(seen)
      let needed = Set(orders.boundaries.map { device + $0.key })
      let regions = location.monitoredRegions.filter { $0.identifier.hasPrefix("today:") }
      for region in regions where !needed.contains(region.identifier) { stop(region) }
      let pending = Set(regions.map { $0.identifier } + history.pending(for: device))
      if let question, !needed.contains(device + question.key) { cancel() }
      guard !needed.isEmpty else { return }
      if location.authorizationStatus == .notDetermined {
        location.requestWhenInUseAuthorization()
        return
      }
      guard
        location.authorizationStatus == .authorizedWhenInUse
          || location.authorizationStatus == .authorizedAlways
      else { return }
      guard try await center.requestAuthorization(options: [.alert, .sound]) else { return }
      for order in orders.boundaries where !pending.contains(device + order.key) {
        // Even a familiar nickname can match the name of a business. Ask on this phone before sending a place to Maps.
        if let later = defaults.object(forKey: device + order.key) as? Date, later > .now {
          continue
        }
        if question == nil {
          question = order
          asking = order.place
          address = order.place
        }
      }
    }
  }
#endif

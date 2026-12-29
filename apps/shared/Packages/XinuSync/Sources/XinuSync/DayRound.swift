import Foundation
@preconcurrency import MapKit
import OSLog
import XinuProtocol

/// The switch stays shut until the device trial. An app never touches Apple data for a try-out.
public enum DayServices {
  public static let enabled = false
  static let log = Logger(subsystem: "xinu-bot", category: "today")
}

extension Daemon {
  func reportDay(_ report: DayReport) async throws -> DayOrders {
    let path = "/today/device"
    let answer = try await send("POST", path, bytes(report, for: "POST", path))
    return try JSONDecoder().decode(DayOrders.self, from: answer)
  }
}

@MainActor
enum DayRound {
  static func run(_ daemon: Daemon) async {
    guard DayServices.enabled, daemon.tryOut == nil else { return }
    do {
      #if os(macOS)
        let mac = MacDay(device: daemon.deviceId)
        try await mac.exchange(with: daemon)
      #elseif os(iOS)
        try await PhoneBoundaries.shared.exchange(with: daemon)
      #endif
    } catch {
      DayServices.log.error("Today could not refresh. It will try again at the next sync.")
    }
  }

  static func place(_ address: String) async throws -> MKMapItem? {
    guard let request = MKGeocodingRequest(addressString: address) else { return nil }
    let places = try await request.mapItems
    return places.count == 1 ? places.first : nil
  }
}

@MainActor
struct Crossings {
  private let defaults: UserDefaults
  private let firedKey = "today.crossed"
  init(_ defaults: UserDefaults) { self.defaults = defaults }
  private var saved: [String] { defaults.stringArray(forKey: firedKey) ?? [] }
  func arm(_ id: String, until: Int) { defaults.set(until, forKey: "watch." + id) }
  func remove(_ id: String) { defaults.removeObject(forKey: "watch." + id) }
  func fired(_ id: String, now: Int) -> Bool {
    guard defaults.integer(forKey: "watch." + id) > now, !saved.contains(id) else { return false }
    defaults.set(saved + [id], forKey: firedKey)
    remove(id)
    return true
  }
  func pending(for prefix: String) -> [String] {
    Array(saved.filter { $0.hasPrefix(prefix) }.prefix(10))
  }
  func delivered(_ id: String) {
    if saved.contains(id) { defaults.set(true, forKey: "delivered." + id) }
  }
  func wasDelivered(_ id: String) -> Bool { defaults.bool(forKey: "delivered." + id) }
  func acknowledge(_ ids: [String]) {
    for id in ids { defaults.removeObject(forKey: "delivered." + id) }
    defaults.set(saved.filter { !ids.contains($0) }, forKey: firedKey)
  }
}

extension DayRound {
  static func exchange(
    lists: @MainActor () async throws -> Void, routes: @MainActor () async throws -> Void
  ) async {
    do { try await lists() } catch { DayServices.log.error("Apple Reminders could not refresh.") }
    guard !Task.isCancelled else { return }
    do { try await routes() } catch { DayServices.log.error("Driving times could not refresh.") }
  }
}

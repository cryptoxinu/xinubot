import Foundation
import Observation
import XinuPlatform
import XinuProtocol
import XinuStore

/// Where this phone is, for one question of the owner at a time (R-589). It is off until the owner signs that it may be
/// said. The phone rounds before anything leaves it, and says nothing while it is locked or another app is in front.
@MainActor @Observable
public final class NearMe {
  /// The owner has signed it here and has not taken it back.
  public private(set) var isOn: Bool
  /// What the system says to it.
  public private(set) var access: PlaceAccess
  /// The Mac has an older version that never asks.
  public private(set) var isTooOld = false
  /// Only a phone can say where it is.
  public var isPossible: Bool { whereabouts != nil }

  @ObservationIgnored private let whereabouts: (any Whereabouts)?
  @ObservationIgnored private let engine: SyncEngine
  @ObservationIgnored private let deviceId: DeviceId
  /// What this device keeps of it. Nil: there is nothing that the Mac may still have to hear.
  @ObservationIgnored private var kept: Bool?
  @ObservationIgnored var keep: (Bool?) throws -> Void = { _ in }
  /// The questions that may still get an answer, and how each is looked for.
  @ObservationIgnored private var open: [String: Task<Here?, Never>] = [:]
  /// Each question is good for one answer.
  @ObservationIgnored private var heard: Set<String> = []
  @ObservationIgnored private var changes = 0
  @ObservationIgnored private var isSigning = false
  @ObservationIgnored var isInFront: () -> Bool = { false }

  /// The bot goes on without the phone after five seconds, and the answer needs a moment to get there.
  static let limit: Duration = .seconds(4)
  private static let wayBack: Duration = .seconds(1)

  init(
    whereabouts: (any Whereabouts)?, engine: SyncEngine, deviceId: DeviceId, kept: Bool?
  ) {
    self.whereabouts = whereabouts
    self.engine = engine
    self.deviceId = deviceId
    self.kept = kept
    isOn = kept == true && whereabouts != nil
    access = whereabouts?.access ?? .refused
  }

  // MARK: The permission

  /// Reads what the Mac has of it. What was turned off here without a connection is told now.
  public func look() async {
    guard let whereabouts else { return }
    access = whereabouts.access
    isTooOld = !(await engine.has("GET /owner-place"))
    let before = changes
    guard !isTooOld, let data = try? await engine.read("/owner-place"),
      let view = try? JSONDecoder().decode(OwnerPlaceView.self, from: data),
      // An answer from before a change says nothing of it.
      !isSigning, before == changes
    else { return }
    if view.phones.contains(deviceId) {
      if !isOn { _ = try? await engine.now(Mutation(kind: .other, route: "DELETE /owner-place")) }
    } else {
      // Taken back on another device, or ended by a restore.
      isOn = false
      set(kept: nil)
    }
  }

  /// At each connection, and only where there is something to compare.
  func settle() async {
    if kept != nil { await look() }
  }

  /// The system is asked before the owner signs: without its yes a signature would be good for nothing.
  public func mayAsk() async -> Bool {
    guard let whereabouts else { return false }
    access = whereabouts.access == .notAsked ? await whereabouts.ask() : whereabouts.access
    return access == .allowed
  }

  public func openSettings() { whereabouts?.openSettings() }

  /// Around the way of a signature to the Mac. Nothing is compared meanwhile.
  func signing(_ send: () async throws -> Void) async throws {
    isSigning = true
    defer { isSigning = false }
    try await send()
    changes += 1
    try keep(true)
    (kept, isOn) = (true, true)
  }

  /// It counts here at once, also without a connection and for a question that is open.
  public func turnOff() async {
    changes += 1
    isOn = false
    withdraw()
    set(kept: false)
    await look()
  }

  private func set(kept new: Bool?) {
    guard new != kept else { return }
    kept = new
    // When this cannot be written, the Mac still has the last word at the next connection.
    try? keep(new)
  }

  // MARK: A question

  /// The app left the front or was locked. Nothing is looked for any more, and no question that is open gets an answer.
  func withdraw() {
    for looking in open.values { looking.cancel() }
    open = [:]
  }

  /// `at`: when the Mac asked, by its own clock.
  func answer(_ ask: PlaceAsked, at: Millis) async {
    guard let whereabouts, isInFront(), heard.insert(ask.askId).inserted else { return }
    let left = Duration.milliseconds(ask.until - at) - Self.wayBack
    let maySay =
      isOn && whereabouts.access == .allowed && left > .zero && ask.purpose.steps != nil
    let looking = Task { () -> Here? in
      guard maySay else { return nil }
      return await whereabouts.now(within: min(left, Self.limit))
    }
    open[ask.askId] = looking
    let place = await looking.value?.rounded(for: ask.purpose)
    // Right before it goes: withdrawn or no longer in front while the phone was looking.
    guard open.removeValue(forKey: ask.askId) != nil, isInFront() else { return }
    // Without a place too: then the bot does not wait.
    await engine.answer(ask.askId, place: place)
  }
}

extension Here {
  /// To a tenth of a degree for the weather and to a hundredth for places. Nil: the system knows it less exactly than the
  /// question needs, and a wrong town is worse than none.
  func rounded(for purpose: PlacePurpose) -> PhonePoint? {
    guard let steps = purpose.steps, let most = purpose.mostOff, (0...most).contains(accuracy),
      (-90...90).contains(lat), (-180...180).contains(lon)
    else { return nil }
    return PhonePoint(lat: (lat * steps).rounded() / steps, lon: (lon * steps).rounded() / steps)
  }
}

extension PlacePurpose {
  /// How many of them make one degree. Nil: a newer Mac asks for something that this app does not know.
  fileprivate var steps: Double? {
    switch self {
    case .weather: 10
    case .places: 100
    case .unknown: nil
    }
  }

  /// In metres.
  fileprivate var mostOff: Double? {
    switch self {
    case .weather: 20_000
    case .places: 2_000
    case .unknown: nil
    }
  }
}

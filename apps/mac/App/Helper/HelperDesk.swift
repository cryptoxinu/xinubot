import DaemonHost
import Foundation
import HelperCore
import Observation
import XinuCompat
import XinuLink
import XinuSecurity
import XinuSync

/// This Mac in the service of the owner's bot on another Mac (R-683). It connects by itself for as long as this app runs and
/// was not stopped. What it may do is chosen on the phone; here it can only be turned off.
@MainActor @Observable
final class HelperDesk {
  /// Off until it has run between two real Macs, as `HELPERS.open` in the daemon, and turned on with it.
  static let isOpen = false

  /// Whether this Mac is there for the house in which it stands, kept over a new start of the app.
  struct Switch: Sendable {
    var isOn: @Sendable () -> Bool
    var set: @Sendable (Bool) -> Void

    private static let name = "HelpsWithHouse"
    static let kept = Switch(
      isOn: { UserDefaults.standard.object(forKey: name) as? Bool ?? true },
      set: { UserDefaults.standard.set($0, forKey: name) })
  }

  let mac: HelperMac
  /// What of this Mac may be lent to that bot for a piece of work. Nil while that is off.
  let lent: LentWork?
  private(set) var isThereForHouse: Bool
  @ObservationIgnored private let house: Switch
  @ObservationIgnored private var isRunning = false

  init(mac: HelperMac, house: Switch, lent: LentWork? = nil) {
    self.mac = mac
    self.house = house
    self.lent = lent
    isThereForHouse = house.isOn()
  }

  /// `house` is what runs here for that bot. The keys of the pairing lie apart from those of this Mac's own bot.
  convenience init(
    config: HostConfig, house: HelperHouse, isOn: Switch = .kept, lent: LentWork? = nil
  ) {
    let service = Self.service(config)
    #if DEBUG
      // An unsigned build has no Keychain of its own.
      let (vault, identities) = (SoftwareVault(), MemoryIdentityStore())
    #else
      let (vault, identities) = (
        EnclaveVault(service: service), KeychainIdentityStore(service: service)
      )
    #endif
    self.init(
      mac: HelperMac(
        name: Compat.deviceName, version: config.version, identities: identities, vault: vault,
        transport: AppWays.standard, place: AppWays.offered,
        work: HelperParts(house: HouseWork(house: house, isOn: isOn.isOn), lent: lent)),
      house: isOn, lent: lent)
  }
  static func service(_ config: HostConfig) -> String { "\(config.hostId).helper" }

  /// Asked for again and again. After a Stop at this Mac it helps nobody until the owner starts it here again.
  func runs(_ may: Bool) async {
    guard may != isRunning || (may && mac.state == .unreadable) else { return }
    isRunning = may
    if may { mac.start() } else { await mac.stop() }
  }

  func setsHouse(_ isOn: Bool) async {
    house.set(isOn)
    isThereForHouse = isOn
    await saysAnew()
  }
  /// What is lent at this moment ends with it.
  func sets(_ what: LentWork.What, _ isOn: Bool) async {
    lent?.sets(what, isOn)
    await saysAnew()
  }
  /// The other bot asks at each new line what this Mac does.
  private func saysAnew() async {
    guard isRunning, mac.isPaired else { return }
    await mac.stop()
    if isRunning { mac.start() }
  }

  /// One sentence for a Mac that is paired, or was.
  static func words(_ state: HelperMac.State) -> String {
    switch state {
    case .alone: "This Mac helps no other bot."
    case .connecting: "This Mac is connecting to your other Mac."
    case .connected: "This Mac is connected to your other Mac."
    case .away: "Your other Mac does not answer. This Mac tries again by itself."
    case .noInternet: "This Mac has no internet. It connects again by itself."
    case .notVerified:
      "What answers is not the Mac that this one was paired with. This Mac tells it nothing."
    case .clock: "The clock of this Mac is wrong. Set it in System Settings, under Date & Time."
    case .tooOld(.app): "Xinu Host on this Mac is too old for your other Mac. Update it here."
    case .tooOld(.daemon): "Xinu Host on your other Mac is too old. Update it there."
    case .removed: "You removed this Mac. Nothing that it kept for your other Mac is left here."
    case .unreadable:
      "The Keychain does not give out the pairing now. Unlock this Mac. If that does not help, remove this Mac on your phone and stop helping here."
    }
  }
  static func words(_ failure: OfferFailure) -> String {
    switch failure {
    case .notBuilt: "This version of Xinu Host cannot help another Mac yet."
    case .noWay: "Nobody can reach this Mac here. Check its internet connection."
    case .clock: words(HelperMac.State.clock(0))
    case .tooOld(let side): words(HelperMac.State.tooOld(side))
    case .wrongKey, .hostForged, .anotherHost:
      "Another Mac answered than the one of your phone. This Mac told it nothing."
    default: "This Mac was not let in. Make a new code and scan it again."
    }
  }
}

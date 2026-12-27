import XinuPlatform

/// Whether this device can sign what permits something, and if not, why (L35, rules 5 and 6).
public enum Approving: Sendable, Equatable {
  case yes
  /// The enrolled face or fingers are others now. A new key takes the place of the old one.
  case changed
  /// The lid is closed, or the sensor rests after too many tries. The key is good, and another device signs meanwhile.
  case resting
  /// Xinu Host is on this Mac, so whoever takes it over would have both.
  case hostHere
  /// This Mac has no Touch ID, or nobody has set it up.
  case noSensor
  /// It could approve and has no key for that.
  case noKey
  /// Another device let it in, and the owner has not said yet that it is theirs. What it signs counts for nothing until
  /// then (R-541). The daemon says where they answer.
  case inQuestion(String)
  /// What is asked for in a try-out would be done by nobody, so it is signed by nobody (R-569).
  case tryOut

  /// `isBarred`: Xinu Host is here, and the owner did not sign that this Mac may approve beside it. `sayFirst`: the
  /// words of the daemon while the owner is asked about this device.
  init(_ vault: any KeyVault, _ keys: KeyRef, isBarred: Bool, sayFirst: String? = nil) {
    if isBarred {
      self = .hostHere
      return
    }
    self =
      switch try? vault.approvalState(keys) {
      case .usable: sayFirst.map(Self.inQuestion) ?? .yes
      case .changed: .changed
      case .resting: .resting
      case .missing, nil: vault.biometry == .none ? .noSensor : .noKey
      }
  }

  /// Another device can give this one a new key.
  public var canPairAgain: Bool { self == .changed || self == .noKey }
}

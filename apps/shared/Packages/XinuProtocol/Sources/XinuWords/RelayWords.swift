import Foundation
import XinuProtocol

/// The words for the relays, the same in the apps and in the menu of Xinu Host (R-353).
extension LinkChoice {
  public var name: String {
    switch self {
    case .auto: "Automatic"
    case .own: "Our relay only"
    case .free: "iroh's free relay only"
    case .unknown: "Another choice"
    }
  }
}

extension LinkView {
  public func relay(_ kind: LinkRelay.Kind) -> LinkRelay? { relays.first { $0.kind == kind } }

  /// Those that this Mac can offer. Without a relay of one's own there is nothing to choose.
  public var choices: [LinkChoice] { relay(.own) == nil ? [] : [.auto, .own, .free] }

  /// The relay that alone may carry, where there is another one that could take over. Nil under "Automatic".
  public var only: LinkRelay.Kind? {
    guard relay(.own) != nil, relay(.free) != nil else { return nil }
    return switch choice {
    case .own: .own
    case .free: .free
    case .auto, .unknown: nil
    }
  }

  /// How this Mac stands with each relay.
  public var freeLine: String {
    freeOn ? "iroh's free relay is ready" : "iroh's free relay does not answer"
  }
  public var ownLine: String? {
    guard relay(.own) != nil else { return nil }
    if ownRefused == true {
      return clockOff == true
        ? "Our relay refuses this Mac, because its clock is wrong"
        : "Our relay does not know this Mac"
    }
    if spent { return "Our relay has used its share for this month" }
    return ownOn == true ? "Our relay is ready" : "Our relay does not answer"
  }
}

extension LinkSpend {
  /// "3.2 of 20 GB this month"
  public var used: String { "\(Self.gigabytes(bytes)) of \(Self.gigabytes(limit)) GB this month" }
  /// "About $1.06 for the whole month"
  public var estimate: String { "About \(Self.dollars(cents)) for the whole month" }

  /// What one tap adds, as far as the relay's own limit goes. Nil when that is reached.
  public var step: String? {
    limit < most ? "\(Self.gigabytes(min(10_000_000_000, most - limit))) GB" : nil
  }
  public var stepPrice: String { Self.dollars(moreCents) }

  private static func gigabytes(_ bytes: Int) -> String {
    let value = (Double(bytes) / 1e9 * 10).rounded(.down) / 10
    return value.formatted(
      .number.precision(.fractionLength(0...1)).locale(Locale(identifier: "en_US")))
  }
  private static func dollars(_ cents: Int) -> String {
    "$" + String(format: "%d.%02d", cents / 100, cents % 100)
  }
}

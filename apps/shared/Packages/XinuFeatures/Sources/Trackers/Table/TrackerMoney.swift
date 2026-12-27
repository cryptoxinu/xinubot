import Foundation
import XinuProtocol

/// An amount in the smallest unit of its currency, as a tracker keeps it.
struct TrackerMoney: Equatable, Sendable {
  let minor: Int64
  let currency: String

  init(minor: Int64, currency: String) { (self.minor, self.currency) = (minor, currency) }

  init?(_ value: JSONValue?) {
    guard case .object(let fields)? = value, case .integer(let minor)? = fields["minor"],
      case .string(let currency)? = fields["currency"]
    else { return nil }
    self.init(minor: minor, currency: currency)
  }

  var value: JSONValue { .object(["minor": .integer(minor), "currency": .string(currency)]) }

  var decimal: Decimal { Decimal(minor) / pow(Decimal(10), Self.digits(of: currency)) }

  /// `-3.50 EUR`: with a point and nothing between the thousands, so that it can be read in one way only.
  var plain: String {
    let style = Decimal.FormatStyle(locale: Locale(identifier: "en_US_POSIX")).grouping(.never)
      .precision(.fractionLength(Self.digits(of: currency)))
    return "\(decimal.formatted(style)) \(currency)"
  }

  /// "1,234.50 EUR" in the way of the region, so that amounts of several currencies stand under each other.
  func written(_ locale: Locale = .current) -> String {
    let style = Decimal.FormatStyle(locale: locale)
      .precision(.fractionLength(Self.digits(of: currency)))
    return "\(decimal.formatted(style)) \(currency)"
  }

  static func isCurrency(_ code: String) -> Bool { digits[code] != nil }

  /// The digits behind the point: 2 for the euro, 0 for the yen.
  static func digits(of currency: String) -> Int { digits[currency] ?? 2 }

  private static let digits: [String: Int] = {
    let codes = Locale.Currency.isoCurrencies.map { $0.identifier.uppercased() }
    return Dictionary(
      uniqueKeysWithValues: Set(codes).map { code in
        let format = NumberFormatter()
        format.locale = Locale(identifier: "en_US_POSIX")
        format.numberStyle = .currency
        format.currencyCode = code
        return (code, format.maximumFractionDigits)
      })
  }()
}

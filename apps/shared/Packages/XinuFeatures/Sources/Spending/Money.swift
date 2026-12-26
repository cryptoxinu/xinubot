import Foundation

/// Money is counted in millionths of a dollar.
enum Money {
  static let dollar = 1_000_000

  /// "$12", "$12.40". Less than a cent is said so, because it is not nothing.
  static func words(_ micro: Int) -> String {
    if micro > 0, micro < dollar / 100 { return "less than \(format(0.01, digits: 2))" }
    let isWhole = micro % dollar == 0
    return format(Double(micro) / Double(dollar), digits: isWhole ? 0 : 2)
  }

  private static func format(_ dollars: Double, digits: Int) -> String {
    dollars.formatted(
      .currency(code: "USD").presentation(.narrow).precision(.fractionLength(digits)))
  }

  /// What somebody typed, with either sign between dollars and cents. Nil when it is no amount, and for "1,000", which
  /// is a thousand to one person and one dollar to another.
  static func micro(_ typed: String) -> Int? {
    let typed = typed.trimmingCharacters(in: .whitespaces)
    guard typed.wholeMatch(of: /\d+,\d{3}/) == nil else { return nil }
    let text = typed.replacing(",", with: ".")
    guard text.wholeMatch(of: /\d{1,6}(\.\d{1,6})?/) != nil, let dollars = Decimal(string: text)
    else { return nil }
    return NSDecimalNumber(decimal: dollars * Decimal(dollar)).intValue
  }
}

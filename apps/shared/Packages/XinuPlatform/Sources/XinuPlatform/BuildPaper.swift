import Foundation

/// The paper that the developer account puts into a build for registered devices. It says from when on the system no
/// longer starts the app, and which of the two push services knows it.
public struct BuildPaper: Sendable, Equatable {
  public let ends: Date
  public let pushEnvironment: String?

  /// Nil when this is no such paper. It is a signed envelope around a property list; the system has checked it.
  public init?(_ file: Data) {
    guard let start = file.range(of: Data("<?xml".utf8)),
      let end = file.range(of: Data("</plist>".utf8), in: start.lowerBound..<file.endIndex),
      let list = try? PropertyListSerialization.propertyList(
        from: file[start.lowerBound..<end.upperBound], format: nil) as? [String: Any],
      let ends = list["ExpirationDate"] as? Date
    else { return nil }
    self.ends = ends
    pushEnvironment = (list["Entitlements"] as? [String: Any])?["aps-environment"] as? String
  }

  /// A build from TestFlight has no such paper. It ends 90 days after it was made, which the build itself says.
  public static let testFlightLife: TimeInterval = 90 * 24 * 60 * 60

  /// When the build in this bundle ends. Nil for one that nobody gave out.
  public static func ends(of bundle: Bundle) -> Date? {
    if let paper = of(bundle) { return paper.ends }
    guard let made = bundle.object(forInfoDictionaryKey: "XinuMadeAt") as? String,
      let date = try? Date(made, strategy: .iso8601)
    else { return nil }
    return date + testFlightLife
  }

  public static func of(_ bundle: Bundle) -> BuildPaper? {
    bundle.url(forResource: "embedded", withExtension: "mobileprovision")
      .flatMap { try? Data(contentsOf: $0) }.flatMap(BuildPaper.init)
  }
}

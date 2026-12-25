import SwiftUI

/// For addresses, amounts, names and everything that gets signed: the system never adds a hyphen that is not there. A
/// hyphen is a letter of an address, so an added one shows another address.
private let noLanguage = TypesettingLanguage.explicit(Locale.Language(identifier: "zxx"))

extension Text {
  /// A localized text brings its own language, and neither this nor what is said around it changes that. So the name in
  /// it is exact, or the whole is made with `init(exactly:)`.
  public func exactly() -> Text { typesettingLanguage(noLanguage) }

  /// A localized sentence with a name, an address or an amount in it.
  public init(exactly words: LocalizedStringResource) {
    self = Text(verbatim: String(localized: words)).exactly()
  }
}

extension View {
  /// The same for all texts inside that are not localized, such as `Text(verbatim:)` and attributed ones.
  public func exactly() -> some View { typesettingLanguage(noLanguage) }
}

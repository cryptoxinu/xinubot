import Foundation
import XinuShared

/// What a widget, a control, Siri or a shortcut asks of the house. Unlocking, opening and heating are not among it, so no
/// shortcut can hold one of them.
enum HouseAsk: Sendable, Equatable {
  case power(String, on: Bool)
  case lock(String)
  case scene(String)
}

/// What came of it, in a sentence that can be said aloud.
struct HouseSaid: Sendable, Equatable {
  enum End: Sendable { case done, failed, needsApp }
  let end: End
  let words: String
}

/// The one way from an intent to the house. The app gives it both parts. In the widget extension there is only the file:
/// it has no key, so nothing can be asked from there.
@MainActor
final class HouseDoor {
  let read: @MainActor () async -> ShownHouse?
  let act: @MainActor (HouseAsk) async -> HouseSaid
  /// Shows the rooms, once the app is in front.
  let open: @MainActor () -> Void

  init(
    read: @escaping @MainActor () async -> ShownHouse?,
    act: @escaping @MainActor (HouseAsk) async -> HouseSaid = { _ in
      HouseSaid(end: .failed, words: "Open Xinu Bot to do this.")
    }, open: @escaping @MainActor () -> Void = {}
  ) {
    (self.read, self.act, self.open) = (read, act, open)
  }

  static func ofFile(_ folder: SharedFolder? = .standard) -> HouseDoor {
    HouseDoor(read: { folder?.read(ShownHouse.self, of: .house)?.content })
  }
}

/// Why it was not done. A shortcut stops at it, and Siri says it.
struct HouseTrouble: Error, CustomLocalizedStringResourceConvertible {
  let words: String
  var localizedStringResource: LocalizedStringResource { "\(words)" }
}

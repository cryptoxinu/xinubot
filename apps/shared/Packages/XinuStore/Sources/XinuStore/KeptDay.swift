import Foundation
import XinuProtocol

/// The day as it was last read, so that it is there with no network, with its age. It lies among the kept lists, sealed,
/// and goes with them whenever anything is removed: a row can quote what goes, under a name that no removal has.
extension Store {
  private static var today: String { "today" }

  public func today() async throws -> Today? {
    try await list(Self.today)?.read(as: Today.self)
  }

  /// `asked`: where this device stood when it asked. False: something was removed since then, so it is not kept.
  @discardableResult
  public func keepToday(_ today: Today, asked: Link) async throws -> Bool {
    let copy = ListCopy(json: try JSONEncoder().encode(today), readAt: today.asOf)
    return try await keepList(copy, as: Self.today, asked: asked)
  }
}

import Foundation

/// Where words of the owner wait that came while the store could not be opened, as on a phone that is locked. It takes
/// something at any time, and may give it back only once the device is unlocked.
public protocol AnswerShelf: Sendable {
  /// Under the same name the later takes the place of the earlier.
  func put(_ data: Data, as name: String) throws
  /// All of it by name. It throws while nothing can be read.
  func read() throws -> [String: Data]
  func remove(_ name: String) throws
  func clear() throws
}

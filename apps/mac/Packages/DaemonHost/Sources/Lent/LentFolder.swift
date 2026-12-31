import Foundation
import HelperCore

/// The one folder in which commands may run on a Mac that is lent (R-730, point 6). This Mac judges that by itself, whatever
/// the other one says.
public struct LentFolder: Equatable, Sendable {
  /// Its real path.
  public let path: String

  /// `given`: a whole path, or one from `~`. `closed`: where Xinu Host keeps its own things. A folder that is not lent throws
  /// `policyBlocked`.
  public init(_ given: String, home: String, closed: [String]) throws(HelperFailure) {
    let home = SandboxText.real(home)
    let whole = given == "~" ? home : given.hasPrefix("~/") ? home + given.dropFirst() : given
    guard whole.hasPrefix("/"), !whole.contains("\0") else {
      throw HelperFailure(.invalidArgument, "a folder has its whole path, or one from ~")
    }
    guard let found = realpath(whole, nil) else {
      throw HelperFailure(.notFound, "there is no such folder on that Mac")
    }
    defer { free(found) }
    let path = String(cString: found)
    var facts = stat()
    guard stat(path, &facts) == 0, facts.st_mode & S_IFMT == S_IFDIR else {
      throw HelperFailure(.notFound, "there is no such folder on that Mac")
    }
    guard Self.mayBeLent(path, home: home, closed: closed.map(SandboxText.real)) else {
      throw HelperFailure(.policyBlocked, "this folder is not lent")
    }
    self.path = path
  }

  /// Something within the home folder, or within another disk. Never one of them whole, nothing hidden and no settings.
  static func mayBeLent(_ path: String, home: String, closed: [String]) -> Bool {
    let parts = names(path)
    let place = names(home)
    let within: ArraySlice<String>
    if isIn(parts, place) {
      within = parts.dropFirst(place.count)
    } else if isSame(parts.first, "Volumes") {
      // The name of the disk comes first.
      within = parts.dropFirst(2)
    } else {
      return false
    }
    guard let first = within.first, !isSame(first, "Library"),
      !parts.contains(where: { $0.hasPrefix(".") })
    else { return false }
    return closed.map(names).allSatisfy { !isIn($0, parts) && !isIn(parts, $0) }
  }

  private static func names(_ path: String) -> [String] {
    path.split(separator: "/").map(String.init)
  }
  /// The disk of a Mac takes no notice of case.
  private static func isSame(_ one: String?, _ other: String) -> Bool {
    one?.compare(other, options: [.caseInsensitive]) == .orderedSame
  }
  private static func isIn(_ path: [String], _ folder: [String]) -> Bool {
    path.count >= folder.count && zip(path, folder).allSatisfy { isSame($0, $1) }
  }
}

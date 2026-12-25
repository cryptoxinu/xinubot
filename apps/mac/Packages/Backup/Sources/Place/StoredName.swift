import Foundation

/// The names of the files at the place for backups, as the daemon has them in `set.ts`. Nothing else there is ever read,
/// written, listed or removed.
enum StoredName {
  static let setFiles: Set = ["db.age", "home.age", "manifest.age", "kept.age"]

  static func isOurs(_ name: String) -> Bool {
    if ["format.json", "claim.age", "ledger.age"].contains(name) { return true }
    let parts = name.split(separator: "/", omittingEmptySubsequences: false).map(String.init)
    switch (parts[0], parts.count) {
    case ("blobs", 2): return isBlob(parts[1])
    case ("sets", 3): return SetName(parts[1]) != nil && setFiles.contains(parts[2])
    default: return false
    }
  }

  private static func isBlob(_ file: String) -> Bool {
    let bytes = Array(file.utf8)
    return bytes.count == 68 && file.hasSuffix(".age")
      && bytes.prefix(64).allSatisfy { (48...57).contains($0) || (97...102).contains($0) }
  }
}

/// `<UTC yyyymmddThhmmssZ>-e<epoch>-s<head seq>`.
public struct SetName: Sendable, Hashable, Identifiable, Comparable {
  public let text: String
  /// When it was taken, by the clock of that moment.
  public let at: Date
  let epoch: Int
  let headSeq: Int
  public var id: String { text }

  public init?(_ text: String) {
    guard
      let found = text.wholeMatch(
        of:
          /([0-9]{4})([0-9]{2})([0-9]{2})T([0-9]{2})([0-9]{2})([0-9]{2})Z-e([0-9]{1,16})-s([0-9]{1,16})/
      )?.output,
      let epoch = Int(found.7), let headSeq = Int(found.8),
      // One number has one form.
      String(epoch) == found.7, String(headSeq) == found.8
    else { return nil }
    let parts = [found.1, found.2, found.3, found.4, found.5, found.6].compactMap { Int($0) }
    let date = DateComponents(
      year: parts[0], month: parts[1], day: parts[2], hour: parts[3], minute: parts[4],
      second: parts[5])
    var calendar = Calendar(identifier: .gregorian)
    calendar.timeZone = .gmt
    // No day 31 of a month with 30.
    guard date.isValidDate(in: calendar), let at = calendar.date(from: date) else { return nil }
    (self.text, self.at, self.epoch, self.headSeq) = (text, at, epoch, headSeq)
  }

  /// By epoch, then by the last event. The clock has no say.
  public static func < (a: SetName, b: SetName) -> Bool {
    (a.epoch, a.headSeq, a.at, a.text) < (b.epoch, b.headSeq, b.at, b.text)
  }
}

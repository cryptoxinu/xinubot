import Foundation
import XinuPlatform

/// A folder that takes a new file while the phone is locked, and gives none back before it is unlocked. No backup holds it.
struct PhoneShelf: AnswerShelf {
  let folder: URL

  static var standard: URL { .applicationSupportDirectory.appending(path: "Answers") }

  func put(_ data: Data, as name: String) throws {
    try FileManager.default.createDirectory(
      at: folder, withIntermediateDirectories: true,
      attributes: [.protectionKey: FileProtectionType.completeUnlessOpen])
    var values = URLResourceValues()
    values.isExcludedFromBackup = true
    var place = folder
    try place.setResourceValues(values)
    try data.write(
      to: folder.appending(path: name), options: [.atomic, .completeFileProtectionUnlessOpen])
  }

  func read() throws -> [String: Data] {
    var all: [String: Data] = [:]
    for name in names { all[name] = try Data(contentsOf: folder.appending(path: name)) }
    return all
  }

  func remove(_ name: String) throws {
    guard names.contains(name) else { return }
    try FileManager.default.removeItem(at: folder.appending(path: name))
  }

  func clear() throws {
    guard FileManager.default.fileExists(atPath: folder.path(percentEncoded: false)) else { return }
    try FileManager.default.removeItem(at: folder)
  }

  /// None while there is no folder.
  private var names: [String] {
    (try? FileManager.default.contentsOfDirectory(atPath: folder.path(percentEncoded: false))) ?? []
  }
}

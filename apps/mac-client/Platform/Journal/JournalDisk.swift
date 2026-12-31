import CryptoKit
import Foundation
import XinuPlatform

/// Keep the choices separate so that a locked Mac can drop yesterday's titles without opening the vault.
struct JournalDisk: Sendable {
  let entries: URL
  private let preferences: URL
  private let key: SymmetricKey
  private let id: String

  init?(_ vault: any MirrorVault, id: String) throws {
    guard vault.persistent else { return nil }
    let place = try vault.open(id)
    guard let root = place.folder, let bytes = place.key else { return nil }
    try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
    entries = root.appendingPathComponent("today.sealed")
    preferences = root.appendingPathComponent("journal.sealed")
    key = SymmetricKey(data: bytes)
    self.id = id
  }

  private func read(_ url: URL, _ purpose: String) throws -> WorkDay? {
    guard FileManager.default.fileExists(atPath: url.path) else { return nil }
    let box = try AES.GCM.SealedBox(combined: Data(contentsOf: url))
    let plain = try AES.GCM.open(box, using: key, authenticating: Data((purpose + id).utf8))
    return try JSONDecoder().decode(WorkDay.self, from: plain)
  }

  func load() throws -> WorkDay {
    dispatchPrecondition(condition: .notOnQueue(.main))
    let saved = try read(entries, "journal/")
    var day = try read(preferences, "journal-settings/") ?? saved ?? WorkDay()
    day.entries = saved?.entries ?? []
    day.purgeGeneration = saved?.purgeGeneration
    return day
  }

  func save(_ day: WorkDay, settings: Bool) throws {
    dispatchPrecondition(condition: .notOnQueue(.main))
    var value = day
    if settings { value.entries = [] }
    let purpose = settings ? "journal-settings/" : "journal/"
    let box = try AES.GCM.seal(
      JSONEncoder().encode(value), using: key, authenticating: Data((purpose + id).utf8))
    guard let data = box.combined else { throw CocoaError(.fileWriteUnknown) }
    try data.write(to: settings ? preferences : entries, options: .atomic)
  }
}

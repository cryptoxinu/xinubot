import Foundation
import Synchronization
import Testing
import XinuPlatform
import XinuSecurity

@testable import XinuMac
@testable import XinuSpeech

/// Where the store of this Mac lies, and the one key that opens it.
@Suite struct MacVaultTests {
  /// The Keychain, as far as the vault sees it.
  private final class Keys: StoreKeys {
    struct Locked: Error {}
    let kept = Mutex<Data?>(nil)
    let isLocked = Mutex(false)
    let made = Mutex<UInt8>(0)
    /// Tells what the vault did, in its order.
    let folderWasThere = Mutex<Bool?>(nil)
    let folder: URL
    init(_ folder: URL) { self.folder = folder }

    func read() throws -> Data? {
      if isLocked.withLock({ $0 }) { throw Locked() }
      return kept.withLock { $0 }
    }
    func make() -> Data {
      let number = made.withLock {
        $0 += 1
        return $0
      }
      let key = Data(repeating: number, count: 32)
      kept.withLock { $0 = key }
      return key
    }
    func destroy() throws {
      let isThere = FileManager.default.fileExists(atPath: folder.path)
      folderWasThere.withLock { $0 = isThere }
      if isLocked.withLock({ $0 }) { throw Locked() }
      kept.withLock { $0 = nil }
    }
  }

  private let folder = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString)
  private let keys: Keys
  init() { keys = Keys(folder) }

  private func vault(isEncrypted: Bool = true) -> MacVault {
    MacVault(folder: folder, keys: keys) { _ in isEncrypted }
  }

  /// What a store leaves in its folder.
  private func write(_ location: StoreLocation) throws -> URL {
    let place = try #require(location.folder)
    try FileManager.default.createDirectory(at: place, withIntermediateDirectories: true)
    let file = place.appending(path: "xinu.db")
    try Data("sealed".utf8).write(to: file)
    return file
  }

  @Test func oneKeyOpensTheStoreEachTime() throws {
    defer { try? FileManager.default.removeItem(at: folder) }
    let first = try vault().open("one")
    #expect(first.key?.count == 32)
    let file = try write(first)
    vault().lock()
    let again = try vault().open("one")
    #expect(again.key == first.key && again.folder == first.folder)
    #expect(FileManager.default.fileExists(atPath: file.path))
    // New keys for the same Mac give the store another name, and it opens as before.
    try vault().move("one", to: "two")
    let moved = try vault().open("two")
    #expect(moved.key == first.key)
    #expect(try Data(contentsOf: #require(moved.folder).appending(path: "xinu.db")).count == 6)
  }

  /// A locked Keychain is not an empty one. Taking it for that would throw the store away.
  @Test func aLockedKeychainCostsNothing() throws {
    defer { try? FileManager.default.removeItem(at: folder) }
    let file = try write(vault().open("one"))
    keys.isLocked.withLock { $0 = true }
    #expect(throws: Keys.Locked.self) { _ = try vault().open("one") }
    #expect(FileManager.default.fileExists(atPath: file.path))
    #expect(keys.made.withLock { $0 } == 1)
  }

  /// Without its key a store is noise, and a new one begins in its place.
  @Test func aStoreWithoutItsKeyIsBegunAnew() throws {
    defer { try? FileManager.default.removeItem(at: folder) }
    let file = try write(vault().open("one"))
    keys.kept.withLock { $0 = nil }
    #expect(try vault().open("one").key == Data(repeating: 2, count: 32))
    #expect(!FileManager.default.fileExists(atPath: file.path))
  }

  @Test func anOpenDiskGetsNothing() throws {
    let vault = vault(isEncrypted: false)
    #expect(!vault.persistent)
    let location = try vault.open("one")
    #expect(location.folder == nil && location.key == nil)
    #expect(keys.made.withLock { $0 } == 0)
    #expect(!FileManager.default.fileExists(atPath: folder.path))
  }

  /// The key goes first, and one that cannot be removed does not keep the folder.
  @Test(arguments: [false, true]) func aWipeLeavesNothing(isStuck: Bool) throws {
    _ = try write(vault().open("one"))
    keys.isLocked.withLock { $0 = isStuck }
    if isStuck {
      #expect(throws: Keys.Locked.self) { try vault().destroy() }
    } else {
      try vault().destroy()
      #expect(keys.kept.withLock { $0 } == nil)
    }
    #expect(keys.folderWasThere.withLock { $0 } == true)
    #expect(!FileManager.default.fileExists(atPath: folder.path))
    keys.isLocked.withLock { $0 = false }
    try vault().destroy()
  }

  /// What was heard in a meeting lies beside the store, sealed with a key of its own, and goes with it.
  @Test @MainActor func aMeetingIsSealedAndGoesWithThePairing() throws {
    let meeting = TakenMeeting(startedAt: .now, title: "Kitchen plans")
    try vault().meetings().save(meeting)
    let place = folder.appending(path: "Meetings")
    let files = try #require(
      FileManager.default.enumerator(at: place, includingPropertiesForKeys: nil)
    ).compactMap { $0 as? URL }.filter { !$0.hasDirectoryPath }
    #expect(files.count == 1)
    let sealed = try Data(contentsOf: #require(files.first))
    #expect(sealed.range(of: Data("Kitchen".utf8)) == nil)
    let store = try #require(keys.kept.withLock { $0 })
    #expect(throws: (any Error).self) {
      try MeetingSeal(Data(repeating: 9, count: 32)).open(sealed)
    }
    #expect(try MeetingSeal(store).open(sealed).range(of: Data("Kitchen".utf8)) != nil)
    #expect(try vault().meetings().all() == [meeting])
    try vault().destroy()
    #expect(!FileManager.default.fileExists(atPath: place.path))
  }

  @Test @MainActor func onAnOpenDiskAMeetingStaysInMemory() throws {
    try vault(isEncrypted: false).meetings().save(TakenMeeting(startedAt: .now))
    #expect(!FileManager.default.fileExists(atPath: folder.path))
  }

  /// The disk is asked also before the folder is made.
  @Test func theDiskOfAFolderThatIsNotThereAnswers() throws {
    let there = FileManager.default.temporaryDirectory
    let values = try there.resourceValues(forKeys: [.volumeIsEncryptedKey])
    let missing = there.appending(path: "\(UUID().uuidString)/a/b")
    #expect(MacVault.isOnEncryptedDisk(missing) == (values.volumeIsEncrypted == true))
  }

  /// No other program of the same team is named, so none may read the container without a question.
  @Test func theAppNamesNobodyWhoMayReadItsData() throws {
    let info = Bundle.main.infoDictionary
    let policy = try #require(info?["NSDataAccessSecurityPolicy"] as? [String: Any])
    #expect((policy["AllowProcesses"] as? [String: Any])?.isEmpty == true)
    #expect(Set(policy.keys) == ["AllowProcesses"])
  }
}

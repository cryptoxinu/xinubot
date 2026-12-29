import CryptoKit
import Foundation
import HelperCore
import HelperTestSupport
import Installations
import Synchronization
import XinuProtocol

@testable import Backup

func repoFile(_ path: String) throws -> Data {
  var root = URL(filePath: #filePath)
  for _ in 0..<6 { root.deleteLastPathComponent() }
  return try Data(contentsOf: root.appending(path: path))
}

/// Ends everything at one moment: from then on nothing is written any more, as after a kill.
final class Killer: Sendable {
  struct Dead: Error {}
  /// How many changes there still are. Nil: it does not kill.
  private let left = Mutex<Int?>(nil)
  func after(_ changes: Int?) { left.withLock { $0 = changes } }
  var hasKilled: Bool { left.withLock { $0 == 0 } }
  func tick() throws {
    try left.withLock { left in
      guard let now = left else { return }
      guard now > 0 else { throw Dead() }
      left = now - 1
      if now == 1 { throw Dead() }
    }
  }
}

/// In place of the Keychain. No test touches the real one.
final class MemoryVault: SecretVault {
  let items = Mutex<[String: Data]>([:])
  let killer: Killer
  init(_ killer: Killer = .init()) { self.killer = killer }
  func read(_ name: String) throws -> Data? { items.withLock { $0[name] } }
  func write(_ name: String, _ value: Data) throws {
    try killer.tick()
    items.withLock { $0[name] = value }
  }
  func delete(_ name: String) throws {
    try killer.tick()
    items.withLock { _ = $0.removeValue(forKey: name) }
  }
  func list() throws -> [StoredSecret] {
    items.withLock { $0.keys.sorted().map { StoredSecret(name: $0, changed: nil) } }
  }
  var names: [String] { items.withLock { $0.keys.sorted() } }
}

final class MemoryStorage: StateStorage {
  let killer: Killer
  let data = Mutex<Data?>(nil)
  init(_ killer: Killer = .init()) { self.killer = killer }
  func load() throws -> Data? { data.withLock { $0 } }
  func save(_ new: Data) throws {
    try killer.tick()
    data.withLock { $0 = new }
  }
}

final class MemoryPlace: PlaceMemory {
  let killer: Killer
  let place = Mutex<BackupPlace?>(nil)
  init(_ killer: Killer = .init()) { self.killer = killer }
  func load() -> BackupPlace? { place.withLock { $0 } }
  func save(_ new: BackupPlace?) {
    guard (try? killer.tick()) != nil else { return }
    place.withLock { $0 = new }
  }
}

struct OpenMac: MacFacts {
  func session() -> SessionState {
    SessionState(loggedIn: true, onConsole: true, locked: false, displayOn: true, lidClosed: nil)
  }
  func bootTime() -> Int { 1 }
  func macosBuild() -> String { "test" }
  func loadPerCore() -> Double { 0 }
  func freeDiskBytes() -> Int { 1 << 40 }
  func freeOutsideBytes() -> Int? { nil }
  func diskBytes() -> Int? { nil }
  func volume() -> DataVolume.State? { nil }
  func memory() -> HostMemory? { nil }
}
struct NoSleepBlock: SleepBlocking {
  func block(_ name: String, seconds: Int) -> UInt32? { nil }
  func release(_ id: UInt32) {}
}
struct NoNotices: Notifying {
  func show(title: String, text: String) async -> Bool { true }
}
struct NothingNeeded: Permissions {
  func status(_ namespace: String) -> Permission { .notNeeded }
  func ask(_ namespace: String) async -> Bool { true }
}

final class Owner: OwnerPrompts {
  let asked = Mutex<[OwnerQuestion]>([])
  let agrees = Mutex(true)
  func confirm(_ question: OwnerQuestion) async throws -> Bool {
    asked.withLock { $0.append(question) }
    return agrees.withLock { $0 }
  }
}

/// The daemon that Xinu Host runs, and what it is asked.
final class FakeControl: DaemonControl, DaemonCalling {
  struct Now {
    var isRunning = true
    var ends = true
    var starts = 0
    var stillness: String?
    var answers: [HelperMethod: JSONValue] = [:]
    var asked: [(method: HelperMethod, params: JSONObject)] = []
  }
  let now = Mutex(Now())
  /// What was there when it was started.
  let onStart = Mutex<@Sendable () -> Void>({})
  let onBackupLook = Mutex<@Sendable () throws -> Void>({})

  func whileStopped(_ work: @escaping @Sendable () throws -> Void) async throws -> Bool {
    let ends = now.withLock { now in
      if now.ends { now.isRunning = false }
      return now.ends
    }
    if ends { try work() }
    return ends
  }
  func standsStill() async -> String? { now.withLock { $0.stillness } }
  /// It was given up, or was never started.
  func falls(_ why: String?) {
    now.withLock { ($0.isRunning, $0.stillness) = (false, why) }
  }
  func start() async {
    onStart.withLock { $0 }()
    now.withLock {
      ($0.isRunning, $0.stillness) = (true, nil)
      $0.starts += 1
    }
  }
  func daemon() throws -> any DaemonCalling {
    guard now.withLock({ $0.isRunning }) else { throw HelperFailure(.toolFailed, "not running") }
    return self
  }
  func ask(_ method: HelperMethod, _ params: JSONValue) async throws -> JSONValue {
    try HelperSchema.shared.check(method, from: "helper", params: params)
    let answer = now.withLock { now in
      now.asked.append((method, params.object))
      return now.answers[method]
    }
    guard let answer else { throw HelperFailure(.unsupported, "no answer") }
    if method == .daemonBackupLook { try onBackupLook.withLock { $0 }() }
    try HelperSchema.shared.check(method, result: answer)
    return answer
  }
  func says(_ method: HelperMethod, _ json: String) throws {
    let value = try JSONDecoder().decode(JSONValue.self, from: Data(json.utf8))
    now.withLock { $0.answers[method] = value }
  }
  func params(_ method: HelperMethod) -> [JSONObject] {
    now.withLock { $0.asked.filter { $0.method == method }.map(\.params) }
  }
}

/// Folders of one test, gone after it.
final class Scratch: Sendable {
  let root: URL
  init() throws {
    root = try Files.real(.forTests).appending(
      path: "xinu-backup-\(UUID().uuidString)", directoryHint: .isDirectory)
    try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
  }
  deinit { try? FileManager.default.removeItem(at: root) }

  func folder(_ path: String) throws -> URL {
    let url = root.appending(path: path, directoryHint: .isDirectory)
    try FileManager.default.createDirectory(at: url, withIntermediateDirectories: true)
    return url
  }
  @discardableResult
  func write(_ path: String, _ text: String) throws -> URL {
    let url = root.appending(path: path)
    try FileManager.default.createDirectory(
      at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
    try Data(text.utf8).write(to: url)
    return url
  }
  /// Every file below, by its path.
  func files(_ path: String = "") -> [String] {
    let all = FileManager.default.subpaths(atPath: root.appending(path: path).path) ?? []
    return all.filter {
      let one = root.appending(path: path).appending(path: $0)
      return (try? PathFacts(one, .place, followsLinks: false))?.isFile == true
    }.sorted()
  }
}

/// The vault, as far as the paper opens it.
final class FakeOpening: VaultOpening {
  /// The public half of each key that it was given, and nil for the end of it.
  let held = Mutex<[Data?]>([])
  let fault = Mutex<HelperFailure?>(nil)
  let tries = Mutex(0)
  func hold(_ key: P256.KeyAgreement.PrivateKey?) {
    held.withLock { $0.append(key?.publicKey.x963Representation) }
  }
  func opensInDrill() async throws {
    tries.withLock { $0 += 1 }
    if let fault = fault.withLock({ $0 }) { throw fault }
  }
}

/// A Mac with everything beside it.
@MainActor
struct Bench {
  let scratch: Scratch
  let data: URL
  let disk: URL
  let killer: Killer
  let vault: MemoryVault
  let storage: MemoryStorage
  let place: MemoryPlace
  let owner = Owner()
  let control = FakeControl()
  let opening = FakeOpening()
  let clock = TestClock()
  let state: StateBox
  let service: HelperService
  let parts: BackupParts

  init(installation: ThisInstallation = ThisInstallation()) throws {
    let killer = Killer()
    try self.init(
      Scratch(), killer, MemoryVault(killer), MemoryStorage(killer), MemoryPlace(killer),
      installation)
  }
  /// The next process, with what the one before has left.
  func restarted() throws -> Bench {
    killer.after(nil)
    return try Bench(scratch, killer, vault, storage, place)
  }

  private init(
    _ scratch: Scratch, _ killer: Killer, _ vault: MemoryVault, _ storage: MemoryStorage,
    _ place: MemoryPlace, _ installation: ThisInstallation = ThisInstallation()
  ) throws {
    (self.scratch, self.killer) = (scratch, killer)
    (self.vault, self.storage, self.place) = (vault, storage, place)
    data = try scratch.folder("data")
    disk = try scratch.folder("disk")
    state = try StateBox(storage: storage)
    service = HelperService(
      .init(
        state: state, secrets: Secrets(vault: vault), mac: OpenMac(), sleep: NoSleepBlock(),
        notices: NoNotices(), prompts: owner, permissions: NothingNeeded(), clock: clock,
        appVersion: "1", posture: { [] }, dates: { [] }, wantsEnclave: false,
        installation: installation))
    parts = BackupParts(
      service: service, memory: place, control: control, clock: clock, data: data,
      vault: opening)
  }

  /// The same, with a disk that does its work here.
  func parts(diskOn queue: DispatchQueue) -> BackupParts {
    BackupParts(
      service: service, memory: place, control: control, clock: clock, data: data, vault: opening,
      disk: DiskLook(clock, on: queue))
  }

  /// Backups of these moments under this key.
  func backups(
    _ key: RecoveryKey, _ sets: [String], version: Int = 1, in disk: String = "disk"
  ) throws {
    let print = try key.derive().fingerprint
    try scratch.write("\(disk)/format.json", #"{"v":\#(version),"fingerprint":"\#(print)"}"#)
    for set in sets { try scratch.write("\(disk)/sets/\(set)/manifest.age", "sealed") }
  }
}

extension Scratch {
  /// As a disk answers that lets nobody read this folder.
  func closed<T>(_ path: String, _ work: () throws -> T) throws -> T {
    let path = root.appending(path: path).path
    chmod(path, 0)
    defer { chmod(path, 0o700) }
    return try work()
  }
  nonisolated(nonsending) func closed<T>(
    _ path: String, _ work: nonisolated(nonsending) () async throws -> T
  ) async throws -> T {
    let path = root.appending(path: path).path
    chmod(path, 0)
    defer { chmod(path, 0o700) }
    return try await work()
  }
}

func failure(_ work: () throws -> some Any) -> HelperFailure? {
  do {
    _ = try work()
    return nil
  } catch { return error as? HelperFailure }
}

extension JSONValue {
  var object: JSONObject { if case .object(let fields) = self { fields } else { [:] } }
}

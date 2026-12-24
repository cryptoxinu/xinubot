import Foundation
import HelperCore
import HelperTestSupport
import Synchronization
import XinuProtocol

@testable import Backup

func repoFile(_ path: String) throws -> Data {
  var root = URL(filePath: #filePath)
  for _ in 0..<6 { root.deleteLastPathComponent() }
  return try Data(contentsOf: root.appending(path: path))
}

/// In place of the Keychain. No test touches the real one.
final class MemoryVault: SecretVault {
  let items = Mutex<[String: Data]>([:])
  func read(_ name: String) throws -> Data? { items.withLock { $0[name] } }
  func write(_ name: String, _ value: Data) throws { items.withLock { $0[name] = value } }
  func delete(_ name: String) throws { items.withLock { _ = $0.removeValue(forKey: name) } }
  func list() throws -> [StoredSecret] {
    items.withLock { $0.keys.sorted().map { StoredSecret(name: $0, changed: nil) } }
  }
  var names: [String] { items.withLock { $0.keys.sorted() } }
}

final class MemoryStorage: StateStorage {
  let data = Mutex<Data?>(nil)
  func load() throws -> Data? { data.withLock { $0 } }
  func save(_ new: Data) throws { data.withLock { $0 = new } }
}

final class MemoryPlace: PlaceMemory {
  let place = Mutex<BackupPlace?>(nil)
  func load() -> BackupPlace? { place.withLock { $0 } }
  func save(_ new: BackupPlace) { place.withLock { $0 = new } }
}

struct OpenMac: MacFacts {
  func session() -> SessionState {
    SessionState(loggedIn: true, onConsole: true, locked: false, displayOn: true, lidClosed: nil)
  }
  func bootTime() -> Int { 1 }
  func macosBuild() -> String { "test" }
  func loadPerCore() -> Double { 0 }
  func freeDiskBytes() -> Int { 1 << 40 }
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
    var answers: [HelperMethod: JSONValue] = [:]
    var asked: [(method: HelperMethod, params: JSONObject)] = []
  }
  let now = Mutex(Now())
  /// What was there when it was started.
  let onStart = Mutex<@Sendable () -> Void>({})

  func stop() async -> Bool {
    now.withLock { now in
      if now.ends { now.isRunning = false }
      return now.ends
    }
  }
  func start() async {
    onStart.withLock { $0 }()
    now.withLock {
      $0.isRunning = true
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
    root = try Files.real(.temporaryDirectory).appending(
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
      PathFacts(root.appending(path: path).appending(path: $0), followsLinks: false)?.isFile == true
    }.sorted()
  }
}

/// A Mac with everything beside it.
@MainActor
struct Bench {
  let scratch: Scratch
  let data: URL
  let disk: URL
  let vault = MemoryVault()
  let place = MemoryPlace()
  let owner = Owner()
  let control = FakeControl()
  let clock = TestClock()
  let state: StateBox
  let service: HelperService
  let parts: BackupParts

  init() throws {
    scratch = try Scratch()
    data = try scratch.folder("data")
    disk = try scratch.folder("disk")
    state = try StateBox(storage: MemoryStorage())
    service = HelperService(
      .init(
        state: state, secrets: Secrets(vault: vault), mac: OpenMac(), sleep: NoSleepBlock(),
        notices: NoNotices(), prompts: owner, permissions: NothingNeeded(), clock: clock,
        appVersion: "1", posture: { [] }, dates: { [] }, wantsEnclave: false))
    parts = BackupParts(
      service: service, memory: place, control: control, clock: clock, data: data)
  }

  /// Backups of these moments under this key.
  func backups(_ key: RecoveryKey, _ sets: [String], version: Int = 1) throws {
    let print = try key.derive().bundle.fingerprint
    try scratch.write("disk/format.json", #"{"v":\#(version),"fingerprint":"\#(print)"}"#)
    for set in sets { try scratch.write("disk/sets/\(set)/manifest.age", "sealed") }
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

import CryptoKit
import Foundation
import HelperTestSupport
import Installations
import Synchronization
import Testing
import XinuProtocol
import XinuSigning

@testable import HelperCore

func repoFile(_ path: String) throws -> Data {
  var root = URL(filePath: #filePath)
  for _ in 0..<6 { root.deleteLastPathComponent() }
  return try Data(contentsOf: root.appending(path: path))
}

final class MemoryVault: SecretVault {
  let items = Mutex<[String: Data]>([:])
  let isLocked = Mutex(false)
  /// The name that it does not write.
  let refuses = Mutex<String?>(nil)
  private func open() throws {
    if isLocked.withLock({ $0 }) { throw HelperFailure(.hostLocked, "not unlocked yet") }
  }
  func read(_ name: String) throws -> Data? {
    try open()
    return items.withLock { $0[name] }
  }
  func write(_ name: String, _ value: Data) throws {
    try open()
    if refuses.withLock({ $0 }) == name { throw HelperFailure(.toolFailed, "not written") }
    if !name.hasPrefix(Secrets.aside), AtRestore(name) == nil {
      Issue.record("say in AtRestore what a restore does with \(name)")
    }
    items.withLock { $0[name] = value }
  }
  func delete(_ name: String) throws {
    try open()
    items.withLock { _ = $0.removeValue(forKey: name) }
  }
  func list() throws -> [StoredSecret] {
    try open()
    return items.withLock { $0.keys.sorted().map { StoredSecret(name: $0, changed: nil) } }
  }
}

final class MemoryStorage: StateStorage {
  let data = Mutex<Data?>(nil)
  let writes = Mutex(0)
  let fails = Mutex(false)
  func load() throws -> Data? { data.withLock { $0 } }
  func save(_ new: Data) throws {
    if fails.withLock({ $0 }) { throw HelperFailure(.toolFailed, "the Keychain said no") }
    data.withLock { $0 = new }
    writes.withLock { $0 += 1 }
  }
}

final class FakeMac: MacFacts {
  let state = Mutex(
    SessionState(loggedIn: true, onConsole: true, locked: false, displayOn: true, lidClosed: nil))
  let boot = Mutex(1_000_000)
  func session() -> SessionState { state.withLock { $0 } }
  func lock(_ on: Bool = true) { state.withLock { $0.locked = on } }
  func bootTime() -> Int { boot.withLock { $0 } }
  func macosBuild() -> String { "test" }
  func loadPerCore() -> Double { 0.25 }
  func freeDiskBytes() -> Int { 100_000_000_000 }
  func freeOutsideBytes() -> Int? { nil }
  func diskBytes() -> Int? { nil }
  let dataVolume = Mutex<DataVolume.State?>(nil)
  func volume() -> DataVolume.State? { dataVolume.withLock { $0 } }
  let free = Mutex<HostMemory?>(
    HostMemory(freeBytes: 20_000_000_000, pressure: 1, swappedOutBytes: 0))
  func memory() -> HostMemory? { free.withLock { $0 } }
}

final class FakeSleepBlock: SleepBlocking {
  let held = Mutex<Set<UInt32>>([])
  private let next = Mutex<UInt32>(1)
  func block(_ name: String, seconds: Int) -> UInt32? {
    let id = next.withLock { value in
      defer { value += 1 }
      return value
    }
    held.withLock { _ = $0.insert(id) }
    return id
  }
  func release(_ id: UInt32) { held.withLock { _ = $0.remove(id) } }
}

final class FakeNotices: Notifying {
  let shown = Mutex<[String]>([])
  func show(title: String, text: String) async -> Bool {
    shown.withLock { $0.append("\(title): \(text)") }
    return true
  }
}

final class FakePrompts: OwnerPrompts {
  let asked = Mutex<[OwnerQuestion]>([])
  let answer = Mutex<@Sendable () async throws -> Bool>({ true })
  func confirm(_ question: OwnerQuestion) async throws -> Bool {
    asked.withLock { $0.append(question) }
    return try await answer.withLock { $0 }()
  }
  func says(_ new: @escaping @Sendable () async throws -> Bool) { answer.withLock { $0 = new } }
}

final class FakePermissions: Permissions {
  let states = Mutex<[String: Permission]>([:])
  let grants = Mutex(true)
  let prompts = Mutex(0)
  func status(_ namespace: String) -> Permission { states.withLock { $0[namespace] ?? .notAsked } }
  func ask(_ namespace: String) async -> Bool {
    prompts.withLock { $0 += 1 }
    let yes = grants.withLock { $0 }
    states.withLock { $0[namespace] = yes ? .ok : .missing }
    return yes
  }
}

/// The daemon's side of the calls the helper makes.
final class FakeDaemon: DaemonCalling {
  typealias Answer = @Sendable (JSONValue) async throws -> JSONValue
  let asked = Mutex<[(method: HelperMethod, params: JSONValue)]>([])
  private let answers = Mutex<[HelperMethod: Answer]>([:])
  func on(_ method: HelperMethod, _ answer: @escaping Answer) {
    answers.withLock { $0[method] = answer }
  }
  func on(_ method: HelperMethod, _ answer: some Encodable) throws {
    let value = try jsonValue(answer)
    on(method) { _ in value }
  }
  func ask(_ method: HelperMethod, _ params: JSONValue) async throws -> JSONValue {
    try HelperSchema.shared.check(method, from: "helper", params: params)
    asked.withLock { $0.append((method, params)) }
    guard let answer = answers.withLock({ $0[method] }) else {
      throw HelperFailure(.unsupported, "no answer")
    }
    return try await answer(params)
  }
  func params(_ method: HelperMethod) -> [JSONObject] {
    asked.withLock { $0.filter { $0.method == method }.map(\.params.fields) }
  }
}

/// A device with its two keys.
struct TestDevice {
  let id: String
  let sign = P256.Signing.PrivateKey()
  let approve = P256.Signing.PrivateKey()
  init(_ id: String) { self.id = "dev_01JZ000000000000000000000\(id)" }
  var signPub: String { pub(sign) }
  var approvePub: String { pub(approve) }
  var approveId: String { keyId(of: approvePub)! }
}

func pub(_ key: P256.Signing.PrivateKey) -> String { base64url(key.publicKey.x963Representation) }
func signature(_ text: String, _ key: P256.Signing.PrivateKey) throws -> String {
  base64url(try key.signature(for: Data(text.utf8)).rawRepresentation)
}

struct TestHost {
  let vault = MemoryVault()
  let storage = MemoryStorage()
  let clock = TestClock()
  let mac = FakeMac()
  let sleep = FakeSleepBlock()
  let notices = FakeNotices()
  let prompts = FakePrompts()
  let permissions = FakePermissions()
  let daemon = FakeDaemon()
  let state: StateBox
  let service: HelperService

  init(
    wantsEnclave: Bool = true, posture: [PostureCheck] = [],
    handlers: [String: any NamespaceHandling] = [:],
    admit: @escaping @Sendable (LinkAdmitParams) async -> Void = { _ in },
    place: @escaping @Sendable () throws -> LinkPlace? = { nil },
    dial: @escaping @Sendable (OfferedLink) async throws -> LinkPlace? = { _ in nil },
    signer: (any HostSigning)? = nil,
    search: FileSearch = FileSearch(ask: { _, _, _, _ in .init(rows: []) }),
    network: @escaping @Sendable () async -> NetworkSeen = { NetworkSeen() },
    readiness: @escaping @Sendable () async -> ReadinessResult = { .unread },
    power: any PowerReading = UnreadPower(), installation: ThisInstallation = ThisInstallation()
  ) throws {
    state = try StateBox(storage: storage)
    service = HelperService(
      .init(
        state: state, secrets: Secrets(vault: vault), mac: mac, sleep: sleep, notices: notices,
        prompts: prompts, permissions: permissions, clock: clock, appVersion: "1.0",
        posture: { posture }, dates: { [] }, wantsEnclave: wantsEnclave, handlers: handlers,
        files: OwnerFiles(accounts: { [] }), search: search, admit: admit, place: place,
        dial: dial, signer: signer, network: network, readiness: readiness, power: power,
        installation: installation))
  }

  var secrets: Secrets { service.parts.secrets }
  var ownPub: String { get throws { pub(try secrets.identity()) } }

  /// A phone that was paired here, with an active approval key.
  func add(_ device: TestDevice, kind: String = "phone", epoch: Int = 7) throws {
    try state.change { state in
      state.epoch = epoch
      state.devices[device.id] = .init(name: "a", kind: kind, signPub: device.signPub)
      state.keys[device.approveId] = .init(
        deviceId: device.id, pub: device.approvePub, state: .active, way: .host)
    }
  }
}

func code(_ work: () throws -> some Any) -> ErrorCode? {
  do {
    _ = try work()
    return nil
  } catch { return (error as? HelperFailure)?.code }
}
func lateCode(_ work: () async throws -> some Any) async -> ErrorCode? {
  do {
    _ = try await work()
    return nil
  } catch { return (error as? HelperFailure)?.code }
}

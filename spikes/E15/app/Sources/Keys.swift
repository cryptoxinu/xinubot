import CryptoKit
import LocalAuthentication
import SwiftUI
import VaultKit

/// The spike's keys: the Enclave's own sealed form of each, as an item of this app's keychain group. That group, and
/// not the key, is what keeps other programs of the account out.
enum KeyStore {
  private static let service = "xinu-spike-e15"

  private static func query(_ name: String) -> [CFString: Any] {
    [kSecClass: kSecClassGenericPassword, kSecAttrService: service, kSecAttrAccount: name, kSecUseDataProtectionKeychain: true]
  }

  static func save(_ data: Data, _ name: String) throws {
    SecItemDelete(query(name) as CFDictionary)
    var item = query(name)
    item[kSecValueData] = data
    item[kSecAttrAccessible] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
    try check(SecItemAdd(item as CFDictionary, nil))
  }

  static func load(_ name: String) throws -> Data? {
    var item = query(name)
    item[kSecReturnData] = true
    var out: CFTypeRef?
    let status = SecItemCopyMatching(item as CFDictionary, &out)
    if status == errSecItemNotFound { return nil }
    try check(status)
    return out as? Data
  }

  static func removeAll() {
    for name in ["host", "sign", "open", "owner"] { SecItemDelete(query(name) as CFDictionary) }
  }

  private static func check(_ status: OSStatus) throws {
    if status != errSecSuccess { throw NSError(domain: NSOSStatusErrorDomain, code: Int(status)) }
  }
}

/// Q1: makes the key once; every later run uses the stored one, also after a restart and after an update of the app.
struct HostKeyScreen: View {
  @Environment(Results.self) private var results
  @State private var delay = 0
  @State private var busy = false

  var body: some View {
    Form {
      Section {
        Button("Make the key") { make() }
        Button("1,000 wraps and openings now") { Task { await run(after: 0) } }
        Button("The same in 30 seconds: lock the Mac now") { Task { await run(after: 30) } }
      } footer: {
        Text("After the restart, sign in, open the app and run it again without making a new key.")
      }
      .disabled(busy)
      ResultLines(q: .q1)
    }
    .formStyle(.grouped)
    .task { if CommandLine.arguments.contains("--auto") { make(); await run(after: 0) } }
  }

  private func make() {
    do {
      try KeyStore.save(Enclave.hostKey().dataRepresentation, "host")
      results.add(.q1, "key made, \(Date.now.formatted(date: .omitted, time: .standard))")
    } catch { results.add(.q1, "no key: \(words(error))") }
  }

  private func run(after seconds: Int) async {
    busy = true
    defer { busy = false }
    try? await Task.sleep(for: .seconds(seconds))
    let up = Int(ProcessInfo.processInfo.systemUptime / 60)
    let line = await Task.detached { () -> String in
      do {
        guard let data = try KeyStore.load("host") else { return "no stored key" }
        let key = try SecureEnclave.P256.KeyAgreement.PrivateKey(dataRepresentation: data)
        let (times, failures) = try wrapAgain(count: 1000, old: key, oldPublic: key.publicKey, new: key.publicKey)
        return "1,000: \(failures) failures, \(times.line)"
      } catch { return "failed: \(words(error))" }
    }.value
    results.add(.q1, "\(line); up \(up) min; \(seconds == 0 ? "screen open" : "after 30 s, locked if you locked it")")
  }
}

/// Q2: an approval key and an opening key, both in the Enclave behind Face ID or Touch ID, under one context.
struct GestureScreen: View {
  enum Way: String, CaseIterable { case ask = "Ask first, then both", lazy = "Let the first use ask" }

  @Environment(Results.self) private var results
  @State private var way = Way.ask
  @State private var waiting: String?
  @State private var counts: [Way: [Int: Int]] = [:]
  @State private var kept: LAContext?

  var body: some View {
    Form {
      Section {
        Picker("Way", selection: $way) { ForEach(Way.allCases, id: \.self) { Text($0.rawValue) } }
        Button("Sign and open") { Task { await go(LAContext()) } }.disabled(waiting != nil)
        Button("Again with the old gesture") { if let kept { Task { await go(kept) } } }.disabled(kept == nil || waiting != nil)
      } footer: {
        Text("Ten tries each way. For the last step, leave the app for five minutes and then use the old gesture.")
      }
      if let waiting {
        Section("How often were you asked?") {
          Text(waiting).font(.footnote)
          HStack { ForEach(0..<4) { n in Button("\(n)") { count(n) }.buttonStyle(.bordered) } }
        }
      }
      Section("So far") {
        ForEach(Way.allCases, id: \.self) { w in
          LabeledContent(w.rawValue, value: (counts[w] ?? [:]).sorted { $0.key < $1.key }.map { "\($0.value) × \($0.key)" }.joined(separator: ", "))
        }
      }
      ResultLines(q: .q2)
    }
    .formStyle(.grouped)
  }

  private func count(_ prompts: Int) {
    counts[way, default: [:]][prompts, default: 0] += 1
    results.add(.q2, "\(way == .ask ? "ask first" : "first use"): \(prompts) prompts; \(waiting ?? "")")
    waiting = nil
  }

  private func go(_ context: LAContext) async {
    let old = context === kept
    context.localizedReason = "Approve the made-up action"
    let way = way
    do {
      let control = try Enclave.control(.whenUnlocked, presence: .biometryCurrentSet)
      if try KeyStore.load("sign") == nil {
        try KeyStore.save(SecureEnclave.P256.Signing.PrivateKey(accessControl: control).dataRepresentation, "sign")
        try KeyStore.save(SecureEnclave.P256.KeyAgreement.PrivateKey(accessControl: control).dataRepresentation, "open")
      }
      if way == .ask && !old {
        _ = try await context.evaluateAccessControl(control, operation: .useKeySign, localizedReason: "Approve the made-up action")
      }
      let pair = Held(context: context)
      let (sign, open) = try await Task.detached { try pair.signAndOpen() }.value
      kept = context
      waiting = String(format: "%@sign %.0f ms, open %.0f ms", old ? "old gesture, " : "", sign, open)
    } catch {
      waiting = nil
      results.add(.q2, "\(old ? "old gesture" : "\(way.rawValue)"): \(words(error))")
    }
  }

  /// The context is used by one task at a time.
  private struct Held: @unchecked Sendable {
    let context: LAContext

    func signAndOpen() throws -> (sign: Double, open: Double) {
      guard let s = try KeyStore.load("sign"), let o = try KeyStore.load("open") else { throw CocoaError(.fileNoSuchFile) }
      let signer = try SecureEnclave.P256.Signing.PrivateKey(dataRepresentation: s, authenticationContext: context)
      let opener = try SecureEnclave.P256.KeyAgreement.PrivateKey(dataRepresentation: o, authenticationContext: context)
      let item = SymmetricKey(size: .bits256)
      let wrap = try VaultWrap.wrap(item, to: opener.publicKey, header: .sample(1))
      let (_, sign) = try milliseconds { try signer.signature(for: Data("made-up approval".utf8)) }
      // R-314 point 2: the item's key is opened and wrapped again for the helper's one-time key.
      let (_, open) = try milliseconds {
        let key = try VaultWrap.open(wrap, with: opener, header: .sample(1))
        return try VaultWrap.wrap(key, to: P256.KeyAgreement.PrivateKey().publicKey, header: .sample(1))
      }
      return (sign, open)
    }
  }
}

/// Q3: as R-314 has it, the owner key is opened once in the Enclave and the 500 items are software work.
struct AgainScreen: View {
  @Environment(Results.self) private var results
  @State private var busy = false

  var body: some View {
    Form {
      Section {
        Button("500 items, once") { Task { await run(1) } }
        Button("500 items, 40 times, for the battery") { Task { await run(40) } }
      } footer: { Text("Unplug the phone for the second. The battery is reported in steps of 1 in 100 at best.") }
      .disabled(busy)
      if busy { ProgressView() }
      ResultLines(q: .q3)
    }
    .formStyle(.grouped)
    .task { if CommandLine.arguments.contains("--auto") { await run(1) } }
  }

  private func run(_ rounds: Int) async {
    busy = true
    let before = battery()
    let line = await Task.detached { () -> String in
      do {
        var all = 0.0, failed = 0
        for _ in 0..<rounds {
          let owner = P256.KeyAgreement.PrivateKey()
          let (r, ms) = try milliseconds {
            try wrapAgain(count: 500, old: owner, oldPublic: owner.publicKey, new: P256.KeyAgreement.PrivateKey().publicKey)
          }
          all += ms
          failed += r.failures
        }
        let device = try Enclave.hostKey()
        let hard = try wrapAgain(count: rounds == 1 ? 500 : 0, old: device, oldPublic: device.publicKey, new: device.publicKey)
        return String(format: "%d × 500: %.0f ms, %d failures", rounds, all, failed) + (rounds == 1 ? "; each in the Enclave: \(hard.failures) failures, \(hard.times.line)" : "")
      } catch { return "failed: \(words(error))" }
    }.value
    results.add(.q3, "\(line); battery \(before) to \(battery())")
    busy = false
  }

  private func battery() -> String {
    #if os(iOS)
      UIDevice.current.isBatteryMonitoringEnabled = true
      let level = UIDevice.current.batteryLevel
      return level < 0 ? "not told" : "\(Int(level * 100))"
    #else
      return "not asked"
    #endif
  }
}

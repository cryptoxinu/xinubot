// Q1 and the Mac half of Q3. Made-up keys only, and no keychain unless asked: the key's data representation is a file.
//   keys make <file> [whenUnlocked]   a new Enclave key, its representation into <file> (0600, must not exist)
//   keys run <file> <count>           wraps and openings with the key of <file>
//   keys again <count>                items wrapped again for a new owner key
//   keys keychain                     may this program use the data protection keychain? (never on the host)
import CoreGraphics
import CryptoKit
import Foundation
import Security
import VaultKit

func say(_ text: String) { print(text); fflush(stdout) }
func reason(_ error: Error) -> String {
  let e = error as NSError
  return "\(e.domain) \(e.code)"
}

/// What the session says of the screen, without naming anybody.
func screen() -> String {
  guard let session = CGSessionCopyCurrentDictionary() as? [String: Any] else { return "no session on the screen" }
  let locked = (session["CGSSessionScreenIsLocked"] as? Bool) ?? false
  return locked ? "locked" : "not locked"
}

func run(_ path: String, _ count: Int) throws {
  let stored = try Data(contentsOf: URL(fileURLWithPath: path))
  let (key, load) = try milliseconds { try SecureEnclave.P256.KeyAgreement.PrivateKey(dataRepresentation: stored) }
  say("screen \(screen()); key restored from \(stored.count) bytes in \(String(format: "%.1f", load)) ms")
  var wraps: [Double] = [], opens: [Double] = [], why: [String: Int] = [:]
  var failures = 0, changedOpened = 0
  for n in 0..<count {
    let item = SymmetricKey(size: .bits256)
    do {
      let (wrap, w) = try milliseconds { try VaultWrap.wrap(item, to: key.publicKey, header: .sample(n)) }
      let (opened, o) = try milliseconds { try VaultWrap.open(wrap, with: key, header: .sample(n)) }
      wraps.append(w)
      opens.append(o)
      if opened != item { failures += 1 }
      if n % 10 == 0 {
        var other = Header.sample(n)
        other.version += 1
        if (try? VaultWrap.open(wrap, with: key, header: other)) != nil { changedOpened += 1 }
      }
    } catch {
      failures += 1
      why[reason(error), default: 0] += 1
    }
  }
  say("\(count) wraps and openings, \(failures) failures \(why.isEmpty ? "" : "\(why)")")
  say("wrap (software)  \(Times(wraps).line)")
  say("open (Enclave)   \(Times(opens).line)")
  say("opened with a changed header: \(changedOpened) of \((count + 9) / 10)")
  say("screen \(screen()) at the end")
}

func again(_ count: Int) throws {
  let new = P256.KeyAgreement.PrivateKey().publicKey
  let owner = P256.KeyAgreement.PrivateKey()
  let device = try Enclave.hostKey()
  // R-314: the owner key is software, wrapped to the device's Enclave key, so a change opens the Enclave once.
  var sender = try HPKE.Sender(recipientKey: device.publicKey, ciphersuite: VaultWrap.suite, info: Data())
  let sealed = try sender.seal(owner.rawRepresentation)
  let ((opened), once) = try milliseconds {
    var r = try HPKE.Recipient(
      privateKey: device, ciphersuite: VaultWrap.suite, info: Data(), encapsulatedKey: sender.encapsulatedKey)
    return try P256.KeyAgreement.PrivateKey(rawRepresentation: r.open(sealed))
  }
  let soft = try wrapAgain(count: count, old: opened, oldPublic: owner.publicKey, new: new)
  say("\(count) items, owner key as ruled (one Enclave opening of \(String(format: "%.1f", once)) ms): \(soft.failures) failures, \(soft.times.line)")
  let hard = try wrapAgain(count: count, old: device, oldPublic: device.publicKey, new: new)
  say("\(count) items, every opening in the Enclave: \(hard.failures) failures, \(hard.times.line)")
}

func keychain() {
  let query: [CFString: Any] = [
    kSecClass: kSecClassGenericPassword, kSecAttrService: "xinu-spike-e15", kSecAttrAccount: "probe",
    kSecUseDataProtectionKeychain: true,
  ]
  var add = query
  add[kSecValueData] = Data("made up".utf8)
  add[kSecAttrAccessible] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
  let added = SecItemAdd(add as CFDictionary, nil)
  say("data protection keychain, add: \(added) \(SecCopyErrorMessageString(added, nil) ?? "" as CFString)")
  if added == errSecSuccess { say("removed: \(SecItemDelete(query as CFDictionary))") }
}

let args = CommandLine.arguments
do {
  switch args.dropFirst().first {
  case "make":
    let access = args.count > 3 ? Access(rawValue: args[3])! : .afterFirstUnlock
    let (key, ms) = try milliseconds { try Enclave.hostKey(access) }
    guard FileManager.default.createFile(
      atPath: args[2], contents: key.dataRepresentation, attributes: [.posixPermissions: 0o600])
    else { throw CocoaError(.fileWriteUnknown) }
    say("made a key, \(access.rawValue), this device only, no presence check, in \(String(format: "%.1f", ms)) ms")
  case "run": try run(args[2], Int(args[3])!)
  case "again": try again(Int(args[2])!)
  case "keychain": keychain()
  default: say("usage: keys make|run|again|keychain"); exit(64)
  }
} catch {
  say("failed: \(reason(error)) \(error)")
  exit(1)
}

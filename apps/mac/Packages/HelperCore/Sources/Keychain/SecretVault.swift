import CryptoKit
import Foundation
import Synchronization
import XinuProtocol
import XinuSigning

public struct StoredSecret: Sendable, Equatable, Identifiable {
  public let name: String
  public let changed: Date?
  public var id: String { name }
  public init(name: String, changed: Date?) {
    self.name = name
    self.changed = changed
  }
}

/// Where secrets lie. Every call throws `host_locked` before the first unlock of the Mac.
public protocol SecretVault: Sendable {
  func read(_ name: String) throws -> Data?
  func write(_ name: String, _ value: Data) throws
  func delete(_ name: String) throws
  func list() throws -> [StoredSecret]
}

/// The rules of the names, above a vault. It logs nothing; who calls it may log the name only.
public final class Secrets: Sendable {
  public static let largest = 65_536
  private let vault: any SecretVault
  /// An entry is read, changed and written in one step.
  private let turn = Mutex(())

  public init(vault: any SecretVault) { self.vault = vault }

  public func get(_ name: String) throws -> String {
    guard let kind = SecretName(name), kind.mayRead else {
      throw HelperFailure(.policyBlocked, "this name is not read here")
    }
    if kind == .identity { return try identity().derRepresentation.base64urlText }
    guard let data = try vault.read(name), let text = String(data: data, encoding: .utf8) else {
      throw HelperFailure(.notFound, "no such secret")
    }
    return text
  }

  /// From the secure form, or typed on another device. An entry of a connection leaves the rest of its bundle alone.
  public func put(_ name: String, _ value: JSONValue) throws {
    guard !["site.", "vault."].contains(where: name.hasPrefix) else {
      throw HelperFailure(.policyBlocked, "a sign-in is stored only with a signature")
    }
    guard let kind = SecretName(name), kind.mayPut else {
      throw HelperFailure(.policyBlocked, "this name is not set here")
    }
    guard kind == .connector else {
      guard let text = value.text, !text.isEmpty, text.utf8.count <= Self.largest else {
        throw HelperFailure(.invalidArgument, "a secret is a text of at most 64 KB")
      }
      return try vault.write(name, Data(text.utf8))
    }
    let given = value.fields
    guard given.count == 2, let entry = given["entry"]?.text, let text = given["value"]?.text,
      (1...128).contains(entry.utf8.count)
    else { throw HelperFailure(.invalidArgument, "an entry has a name and a text") }
    try turn.withLock { _ in
      var bundle: JSONObject = [:]
      if let old = try vault.read(name) {
        guard case .object(let fields)? = try? JSONDecoder().decode(JSONValue.self, from: old)
        else { throw HelperFailure(.toolFailed, "the bundle cannot be read") }
        bundle = fields
      }
      bundle["entered"] = .object(
        bundle.object("entered").merging([entry: .string(text)]) { _, new in new })
      try writeBundle(name, bundle)
    }
  }

  /// What the daemon obtained or renewed. It cannot read through this.
  public func store(_ name: String, _ text: String) throws {
    guard let kind = SecretName(name), kind.isBundle else {
      throw HelperFailure(.policyBlocked, "this name is not stored here")
    }
    guard
      case .object(let fields)? = try? JSONDecoder().decode(JSONValue.self, from: Data(text.utf8))
    else { throw HelperFailure(.invalidArgument, "a bundle is one JSON object") }
    try turn.withLock { _ in try writeBundle(name, fields) }
  }

  private func writeBundle(_ name: String, _ fields: JSONObject) throws {
    let data = try JSONEncoder().encode(JSONValue.object(fields))
    guard data.count <= Self.largest else {
      throw HelperFailure(.invalidArgument, "a bundle has at most 64 KB")
    }
    try vault.write(name, data)
  }

  public func delete(_ name: String) throws {
    guard let kind = SecretName(name), kind.mayDelete else {
      throw HelperFailure(.policyBlocked, "this name is not deleted here")
    }
    try vault.delete(name)
  }

  public func list() throws -> [StoredSecret] {
    try vault.list().filter {
      SecretName($0.name) != nil && !["daemon.identity", "link.host"].contains($0.name)
    }
  }

  /// The daemon's own key. It is made here, once, and no operation replaces it.
  public func identity() throws -> P256.Signing.PrivateKey {
    try turn.withLock { _ in
      let name = "daemon.identity"
      if let data = try vault.read(name) {
        guard let key = try? P256.Signing.PrivateKey(derRepresentation: data) else {
          throw HelperFailure(.toolFailed, "the identity key cannot be read")
        }
        return key
      }
      let key = P256.Signing.PrivateKey()
      try vault.write(name, key.derRepresentation)
      return key
    }
  }

  /// The key under which phones find this Mac. It is made here, once, and only `xinu-link` gets it. Another one would
  /// mean that every phone has to be paired again, so one that cannot be read is no reason to make it anew.
  public func linkKey() throws -> Data {
    try turn.withLock { _ in
      let name = "link.host"
      if let key = try vault.read(name) {
        guard LinkKeys.publicKey(of: key) != nil else {
          throw HelperFailure(.toolFailed, "the key of the link cannot be read")
        }
        return key
      }
      let key = LinkKeys.newSecret()
      try vault.write(name, key)
      return key
    }
  }
}

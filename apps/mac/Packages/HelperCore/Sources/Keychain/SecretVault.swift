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
  let vault: any SecretVault
  /// Whoever reads and then writes does both in one step, and so nobody else writes or deletes in between.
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
    let given = try Self.given(name, value)
    try turn.withLock { _ in
      switch given {
      case .text(let text): try vault.write(name, Data(text.utf8))
      case .entry(let entry, let text): try enter(name, [entry: text])
      }
    }
  }

  private enum Given {
    case text(String)
    case entry(String, String)
  }
  private static func given(_ name: String, _ value: JSONValue) throws -> Given {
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
      return .text(text)
    }
    let given = value.fields
    guard given.count == 2, let entry = given["entry"]?.text, let text = given["value"]?.text,
      (1...128).contains(entry.utf8.count)
    else { throw HelperFailure(.invalidArgument, "an entry has a name and a text") }
    return .entry(entry, text)
  }
  private func enter(_ name: String, _ entries: [String: String]) throws {
    var bundle = try object(name) ?? [:]
    bundle["entered"] = .object(
      bundle.object("entered").merging(entries.mapValues { .string($0) }) { _, new in new })
    try writeBundle(name, bundle)
  }
  private func object(_ name: String) throws -> JSONObject? {
    guard let old = try vault.read(name) else { return nil }
    guard case .object(let fields)? = try? JSONDecoder().decode(JSONValue.self, from: old)
    else { throw HelperFailure(.toolFailed, "the bundle cannot be read") }
    return fields
  }

  /// From a device that the owner is still asked about (R-541). What is there already stays; a new one lies apart, where
  /// no operation reads it, until the owner has said that the device is theirs.
  public func putAside(_ name: String, _ value: JSONValue, by deviceId: String) throws {
    let given = try Self.given(name, value)
    try turn.withLock { _ in
      guard try vault.read(name) == nil else {
        throw HelperFailure(.conflict, "there is one with this name already")
      }
      let place = Self.aside(deviceId)
      var all = try object(place) ?? [:]
      switch given {
      case .text(let text): all[name] = .string(text)
      case .entry(let entry, let text):
        all[name] = .object(all.object(name).merging([entry: .string(text)]) { _, new in new })
      }
      try writeBundle(place, all)
    }
  }
  /// The device is the owner's. Where they have put in one of their own meanwhile, that one stays.
  public func releaseAside(of deviceId: String) throws {
    try turn.withLock { _ in
      let place = Self.aside(deviceId)
      guard let all = try object(place) else { return }
      for (name, value) in all where try vault.read(name) == nil {
        if let text = value.text {
          try vault.write(name, Data(text.utf8))
        } else {
          try enter(name, value.fields.compactMapValues(\.text))
        }
      }
      try vault.delete(place)
    }
  }
  public func dropAside(of deviceId: String) throws {
    try turn.withLock { _ in try vault.delete(Self.aside(deviceId)) }
  }
  /// No name of a secret, so it is neither read, listed nor deleted by one.
  private static func aside(_ deviceId: String) -> String { waiting + deviceId }
  static let waiting = "aside."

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
    try turn.withLock { _ in try vault.delete(name) }
  }

  public func list() throws -> [StoredSecret] {
    try vault.list().filter { secret in
      SecretName(secret.name).map { ![.identity, .link, .house].contains($0) } ?? false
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

  static let guest = "vm."
  /// The password of the one account of a bot's Mac (L60, rule 4). It is no name that anybody can ask for: no operation of
  /// the daemon reads, lists or deletes it. Nil takes it away.
  public func keepGuestLogin(of space: String, _ password: String?) throws {
    let name = "\(Self.guest)\(space).login"
    try turn.withLock { _ in
      if let password { try vault.write(name, Data(password.utf8)) } else { try vault.delete(name) }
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

  /// For `xinu-house` alone: the keys of the devices at home. No operation of the daemon leads here.
  public func houseRead(_ name: String) throws -> Data? {
    try Self.needHouse(name)
    return try vault.read(name)
  }
  /// Nothing in it: the last device is gone, and its key goes too.
  public func houseStore(_ name: String, _ value: Data) throws {
    try Self.needHouse(name)
    guard value.count <= Self.largest else {
      throw HelperFailure(.invalidArgument, "a secret has at most 64 KB")
    }
    try turn.withLock { _ in
      if value.isEmpty { try vault.delete(name) } else { try vault.write(name, value) }
    }
  }
  private static func needHouse(_ name: String) throws {
    guard SecretName(name) == .house else {
      throw HelperFailure(.policyBlocked, "this is no name of the house")
    }
  }

  /// With it the mark of a network is made (R-486): one network has another mark in each installation. It is made here,
  /// once, and shared only with paired helpers in the signed house greeting.
  public func networkKey() throws -> Data {
    try turn.withLock { _ in
      if let key = try vault.read(Self.network) { return key }
      let key = SymmetricKey(size: .bits256).withUnsafeBytes { Data($0) }
      try vault.write(Self.network, key)
      return key
    }
  }
  /// No name of a secret, so it is neither read, listed nor deleted by one.
  static let network = "network.mark"
}

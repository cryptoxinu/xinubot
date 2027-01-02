import Foundation

/// What a guest could share with this Mac. The framework has no camera of its own: one would come over USB, or as a device
/// that somebody made, which is `other`.
public enum ShareKind: String, CaseIterable, Codable, Sendable {
  case folder, clipboard, sound, microphone, usb, other
}

/// The size of a guest, as the daemon says it.
public struct GuestSize: Codable, Equatable, Sendable {
  public var memoryMb: UInt64
  public var cpus: Int

  public init(memoryMb: UInt64, cpus: Int) {
    self.memoryMb = memoryMb
    self.cpus = cpus
  }
}

/// The model and the identity of a guest, as `machine.json` keeps them. They are made with the guest and never
/// change. `os`: of the image that it was made from.
public struct MachineIdentity: Codable, Equatable, Sendable {
  public var model: Data
  public var identity: Data
  public var os: String

  public init(model: Data, identity: Data, os: String) {
    self.model = model
    self.identity = identity
    self.os = os
  }
}

/// What opens the daemon's proxy for one start of the guest. It comes in a message, never as an argument, and never goes
/// into the guest.
public struct ProxyCredential: Codable, Equatable, Sendable, CustomStringConvertible {
  public var username: String
  public var password: String

  public init(username: String, password: String) {
    self.username = username
    self.password = password
  }

  /// So that no log and no error ever holds it.
  public var description: String { "the credential of this start" }

  public var authorization: String {
    "Basic " + Data("\(username):\(password)".utf8).base64EncodedString()
  }
}

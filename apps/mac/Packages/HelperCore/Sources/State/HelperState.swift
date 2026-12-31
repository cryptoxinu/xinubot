import Foundation
import Installations
import XinuProtocol

/// What the helper knows by itself and takes from nobody. It lies in one Keychain item of the app.
public struct HelperState: Codable, Sendable, Equatable {
  public struct Device: Codable, Sendable, Equatable {
    public var name: String
    public var kind: String
    public var signPub: String
    public var revoked = false
    /// The digest of the signed body that enrolled it without an approval key.
    public var enrolment: String?
    /// Another device let it in, and the daemon has not said yet that the owner calls it theirs. Nil in what a version
    /// without it wrote, and of one that was paired at this Mac.
    public var asked: Bool?
  }

  public struct ApprovalKey: Codable, Sendable, Equatable {
    public enum State: String, Codable, Sendable { case pending, active, retired }
    /// How it came: at Xinu Host with local authentication, or signed on another device.
    public enum Way: String, Codable, Sendable { case host, device }
    public var deviceId: String
    public var pub: String
    public var state: State
    public var way: Way
    /// The digest of the signed body that brought it, so that a repeat is known.
    public var enrolment: String?
  }

  public struct UsedApproval: Codable, Sendable, Equatable {
    public var expiresAt: Int
    /// What it was used for: the digest of the content, and the operation.
    public var digest: String
    public var operation: String
    public var followed = false
  }

  public struct SignedRule: Codable, Sendable, Equatable {
    public var epoch: Int
    public var revision: Int
    /// The digest of the signed body.
    public var digest: String
    public var removed: Bool
    /// The bodies without a version that were in force here, with their end, and those that the daemon named as earlier,
    /// so that none of them comes back.
    public var begun: [String: Int]?
    /// It was taken away without a signature, alone or with its bot, so this body never counts again.
    public var closed: KnownRule.Closed?
    /// Nothing up to it is newer, as the daemon said when it took something away. `revision` is what the owner signed.
    public var floor: Int?

    var top: Int { max(revision, floor ?? 0) }
  }

  /// A folder that was closed, or a "Never" of the owner.
  public struct ClosedOne: Codable, Sendable, Equatable {
    /// When this Mac heard of it, in milliseconds.
    public var at: Int
    public var value: RefusedForGood?
    /// Of a folder: where it is, so that it stays closed in an open one also when the daemon has forgotten it.
    public var path: String?
  }

  public var epoch: Int?
  public var devices: [String: Device] = [:]
  /// By key id. A record is never removed once the key was active, so no id comes back.
  public var keys: [String: ApprovalKey] = [:]
  public var switches: Set<String> = []
  var chosenFolders: [ChosenFolders.Choice]?
  /// By `UsedApproval` name: key id and nonce.
  public var used: [String: UsedApproval] = [:]
  public var grantUses: [String: Int] = [:]
  public var revokedGrants: Set<String> = []
  /// The end of the developer membership, typed by the owner.
  public var membershipEnds: Int?
  /// When the page for loss and leaving was last printed. The page itself is kept nowhere.
  public var lossPagePrinted: Int?
  /// Who may administer this Mac, as the owner confirmed it.
  public var administrators: Set<String>?
  /// The version of the app under which each permission was last seen to be there.
  public var lastGood: [String: String] = [:]
  public var bootTime: Int?

  /// The newest that the owner signed for each rule of the policy, by its kind and key. Nil in a state that a version
  /// without it wrote: whatever was taken back until then is not known here.
  public var policyRules: [String: SignedRule]?
  /// By kind and id.
  public var closedOnes: [String: ClosedOne]?

  /// Devices revoked at this Mac of which the daemon has not said that it knows.
  public var pendingRevocations: Set<String>?
  /// Until when a higher epoch of the daemon counts, as the owner has signed a way back to earlier data.
  public var returnsUntil: Int?
  /// The epoch of the last restore whose report the owner has read.
  public var acceptedRestore: Int?
  /// What a restore that is under way took the place of, so that it can be given up.
  public var aside: Aside?
  public struct Aside: Codable, Sendable, Equatable {
    var devices: [String: Device]
    var keys: [String: ApprovalKey]
    var switches: Set<String>
    var pendingRevocations: Set<String>?
    var returnsUntil: Int?
    var alarmDevices: [AlarmDevice]?
    var alarmRung: Bool?
  }

  /// The owner's choices for items of the vault, by the item.
  public var vaultChosen: [String: VaultChosen]?

  /// The owner cut this Mac off from the outside, until they take it back here (SEC-129).
  public var isolated: Bool?
  /// The free relay on which this Mac is. Paired phones know it.
  public var freeRelay: String?

  /// The phones that Xinu Host itself tells when the daemon stays down, as the daemon named them last.
  public var alarmDevices: [AlarmDevice]?
  /// They were told that it is down, and not yet that it works again.
  public var alarmRung: Bool?

  /// The version of macOS under which a test text was seen to leave.
  public var textsProvenOn: String?
  /// Whether the owner turned sending on, and it was proven under this version of macOS.
  func textsLeave(on build: String) -> Bool {
    switches.contains(Switches.texting) && textsProvenOn == build
  }
  /// Recorded before hand-over, by action: a day if seen to leave, otherwise eight days.
  public var textsSent: [String: SentText]?
  var textWork: TextWorkLedger?
  /// The action alone prevents a second send. Only the message id lets us check the outcome.
  public struct SentText: Codable, Sendable, Equatable {
    public var at: Int
    /// What Messages calls it, once its row was seen.
    public var id: String?
    /// When it was seen to have left.
    public var sentAt: Int?
  }

  /// The record that this installation stands on, where the computer is another person's. No other will do (R-242).
  public var binding: Binding?
  /// The build that the owner has signed for and that the operator may put in place (R-254).
  public var agreed: Agreed?
  public struct Agreed: Codable, Sendable, Equatable {
    public var version: String
    public var digest: String
    public var commit: String?
    public init(version: String, digest: String, commit: String? = nil) {
      self.version = version
      self.digest = digest
      self.commit = commit
    }
  }

  /// The copy that the owner has signed for on their own device, from the moment when it goes in place until its epoch
  /// counts here (R-725).
  public var ownersCopy: OwnersCopy?
  public struct OwnersCopy: Codable, Sendable, Equatable {
    public let set: String
    public init(set: String) { self.set = set }
  }

  public init() {}

  func activeKey(of deviceId: String) -> String? {
    keys.first { $0.value.deviceId == deviceId && $0.value.state == .active }?.key
  }
}

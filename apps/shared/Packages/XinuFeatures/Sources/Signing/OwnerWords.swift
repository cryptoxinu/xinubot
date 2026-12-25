import Foundation
import XinuProtocol

/// What the owner's own signed requests do, in full sentences.
enum OwnerWords {
  static func title(_ body: OwnerBody) -> String {
    switch body {
    case .policy: "Confirm a change of your rules"
    case .limit(let limit): "Raise a limit to \(money(limit.ceilingMicro))"
    case .proposal(let proposal):
      proposal.confirmReplace ? "Replace what is believed now" : "Keep this suggestion"
    case .automation(let automation):
      automation.purpose == .enable ? "Switch on automations" : "Bring automations back"
    case .purge(let purge):
      isAllOfAccounts(purge) ? "Forget what a connection read" : "Delete for good"
    case .resume: "Let Xinu Bot work again"
    case .houseRemove: "Remove the house, with its devices, rooms and scenes"
    case .houseNoHeat(let thing): "Let \(thing.name) go on without your signature"
    case .folder: "Give access to a folder"
    case .resolve(let resolve):
      resolve.outcome == .confirmed ? "Say that this happened" : "Say that this did not happen"
    case .device: "Add a device"
    case .release(let release): "Release version \(release.version)"
    case .vaultSetup: "Set up your vault"
    case .vaultChoice: "Choose what bots may use"
    case .vaultDevice: "Let a device open your vault"
    case .vaultRekey: "Change the key of your vault"
    }
  }

  /// What stands on the button that signs it.
  static func act(_ body: OwnerBody) -> String {
    switch body {
    case .policy: "Confirm change"
    case .limit(let limit): "Raise to \(money(limit.ceilingMicro))"
    case .proposal(let proposal): proposal.confirmReplace ? "Replace" : "Keep"
    case .automation(let automation):
      automation.purpose == .enable ? "Switch on" : "Bring back"
    case .purge: "Delete for good"
    case .resume: "Let it work"
    case .houseRemove: "Remove the house"
    case .houseNoHeat: "Let it go on"
    case .folder: "Give access"
    case .resolve(let resolve): resolve.outcome == .confirmed ? "It happened" : "It did not happen"
    case .device: "Add device"
    case .release: "Release"
    case .vaultSetup: "Set up"
    case .vaultChoice: "Allow"
    case .vaultDevice: "Let it open"
    case .vaultRekey: "Change the key"
    case .houseRemove: "Remove"
    case .houseNoHeat: "Confirm"
    }
  }

  static func fields(_ body: OwnerBody) -> [ActionWords.Field] {
    let pairs: [(String, String?)] =
      switch body {
      case .policy(let policy):
        [("Change", policy.pendingId), ("Its digest", policy.diffDigest)]
      case .limit(let limit): [("Limit", limit.limit), ("Only for the run", limit.runId)]
      case .proposal: []
      case .automation: []
      case .purge(let purge):
        isAllOfAccounts(purge)
          ? [
            ("What goes", "Everything that was read through it, and what your bots made of that"),
            ("Stays", "What you wrote yourself"), ("Undo", "Not possible"),
          ] : [("Items", purge.refs.joined(separator: "\n"))]
      case .resume: []
      case .houseRemove: []
      case .houseNoHeat(let thing):
        [("Thing", thing.name), ("What you say of it", "What it runs does not heat")]
      case .folder(let folder):
        [
          ("Folder", folder.path),
          ("Access", folder.access == .write ? "Read and change" : "Read only"),
        ]
      case .resolve(let resolve): [("Action", resolve.actionId)]
      case .device(let device):
        [
          ("Name", device.name), ("Kind", Self.words(device.deviceKind)),
          (
            "Can approve",
            device.approvePub == nil
              ? "No" : "Yes, with its own \(device.deviceKind == .phone ? "Face ID" : "Touch ID")"
          ),
        ]
      case .release(let release):
        [("Version", release.version), ("Commit", release.commit), ("Its digest", release.digest)]
      case .vaultSetup: []
      case .vaultChoice(let choice):
        [
          ("Item", choice.item),
          ("Bots may use", VaultWords.word(.init(rawValue: choice.choice.rawValue))),
        ]
      case .vaultDevice(let device): [("Device", device.forDevice)]
      case .vaultRekey(let rekey): [("Items", rekey.items.formatted())]
      }
    return pairs.compactMap { name, value in
      value.map { ActionWords.Field(id: name, name: name, value: $0) }
    }
  }

  /// All that came from one account, as an item of a purge.
  static func readFrom(_ account: AccountId) -> String { all + account }
  private static let all = "from:"
  private static func isAllOfAccounts(_ purge: OwnerPurge) -> Bool {
    !purge.refs.isEmpty && purge.refs.allSatisfy { $0.hasPrefix(all) }
  }

  private static func words(_ kind: OwnerDevice.DeviceKind) -> String {
    switch kind {
    case .phone: "Phone"
    case .mac: "Mac"
    }
  }

  /// Each automation whose digest is signed, by bot, name and version (R-120).
  static func automations(_ body: OwnerBody) -> [AutomationRef] {
    switch body {
    case .policy(let policy): policy.automations ?? []
    case .proposal(let proposal): proposal.automations ?? []
    case .automation(let automation): automation.items
    default: []
    }
  }

  private static func money(_ micro: Int) -> String {
    (Double(micro) / 1_000_000).formatted(.currency(code: "USD"))
  }
}

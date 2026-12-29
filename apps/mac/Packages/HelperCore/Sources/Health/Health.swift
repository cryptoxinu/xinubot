import Foundation
import Installations
import XinuProtocol

/// A row of the health window: what it is, how it is, and one sentence for the owner.
public struct HealthRow: Sendable, Equatable, Identifiable {
  public enum Weight: Int, Sendable { case fine, notice, fault, critical }
  public let component: String
  /// Its name, where the sentence alone does not say what it is about.
  public let title: String?
  public let state: String
  public let sentence: String
  public let weight: Weight
  public let id: String
  /// macOS does not give what the owner switched on.
  public var isPermission: Bool { component.hasPrefix("permission.") }
  /// `key` tells apart rows of one component.
  public init(
    _ component: String, _ state: String, _ sentence: String, _ weight: Weight, key: String = "",
    title: String? = nil
  ) {
    id = key.isEmpty ? component : "\(component) \(key)"
    self.component = component
    self.title = title
    self.state = state
    self.sentence = sentence
    self.weight = weight
  }
}

public enum DaemonCondition: Sendable, Equatable {
  /// It just said that it serves.
  case running
  case starting, restoring, retrying, stopping, stopped
  /// It runs and does not answer.
  case silent
  /// A Stop was asked for, and something may still run.
  case stopIncomplete
  /// Why, in one sentence.
  case down(String)
  /// Why a restore stands still. The window "Backup" has what to do.
  case restoreWaits(String)
}

/// What texting is on this host. Spike E6 has not measured it, so the careful form is shown.
public enum Texting {
  public static let sentence =
    "Whether texts can be sent from this Mac has not been measured. Until then you send them yourself."
  public static let button = "Copy and open Messages"
  /// What it is on this Mac, and the button that the chat app here shows for it.
  public static let row = "\(sentence) The button for it here is “\(button)”."
  /// Once the owner's test text was seen to leave.
  public static let works =
    "Xinu Bot reads the texts of this Mac, and sends one after you have signed it."
}

/// Everything the rows are made of, read before with status calls only.
public struct HealthInputs: Sendable {
  /// False until the Mac was looked at once.
  public var isChecked = false
  public var daemon: DaemonCondition = .starting
  public var restarted = false
  public var locked = false
  /// False while another account of this Mac is at the screen.
  public var atScreen = true
  public var signatureFault = false
  public var epoch: Int?
  public var daemonEpoch: Int?
  public var permissions: [HelperNamespace] = []
  /// Texts can be sent from this Mac.
  public var textsLeave = false
  /// The version under which each permission was last seen to be there, and the version now.
  public var lastGood: [String: String] = [:]
  public var version = ""
  public var posture: [PostureFinding] = []
  /// Who may administer this Mac now. Nil when it could not be read.
  public var administrators: Set<String>?
  public var dates = HostDates()
  public var address = HostAddress()
  /// The address the running daemon was told.
  public var startedWith: HostAddress?
  /// Addresses on which the daemon or the link takes calls from other computers.
  public var openPorts: [String] = []
  /// Nil when the data has no volume of its own.
  public var volume: DataVolume.State?
  /// Nil when the Mac did not say.
  public var memory: HostMemory?
  /// Nil in a build without the link, whose devices come over the private network.
  public var link: LinkHealth?
  /// The choice of the relay and how it stands with each, as the daemon said it last.
  public var relays: LinkView?
  /// On the computer of another person: what they call themselves.
  public var operatorName: String?
  /// On a computer that carries somebody else as well: how short it is.
  public var host: HostNotice?
  public var now = Date()
  /// The rows the daemon knows: its modules, the disk, the audit chain, jobs, accounts.
  public var reported: [HealthComponent] = []
  public init() {}
}

public func healthRows(_ i: HealthInputs) -> [HealthRow] {
  // Without room on the disk little else works, so it stands before all the rest.
  var rows = i.reported.filter { $0.component == diskComponent }.map { reportedRow($0, key: "") }
  if i.signatureFault {
    rows.append(
      .init(
        "helper_signature", "mismatch",
        "A part of Xinu Bot does not match its signature. Actions on your Mac are off.", .critical))
  }
  if let volume = i.volume {
    let weight: HealthRow.Weight = volume == .open ? .fine : .critical
    rows.append(.init("volume", volume.rawValue, volume.sentence, weight))
  }
  rows.append(daemonRow(i.daemon))
  if let daemon = i.daemonEpoch, let own = i.epoch, daemon != own {
    rows.append(
      .init(
        "epoch", "mismatch",
        "The data of Xinu Bot is from another time than this Mac expects. Signed actions are off.",
        .critical))
  }
  if i.restarted {
    rows.append(.init("host", "restarted", "This Mac restarted.", .notice))
  }
  if let name = i.operatorName {
    rows.append(
      .init(
        "installation", "hosted",
        "This Xinu Bot belongs to another person than this computer. \(name) runs the computer.",
        .fine))
  }
  if let days = i.host?.shortDays.count, days > 0 {
    rows.append(
      .init(
        "installation", "short",
        "This Mac also carries somebody else’s Xinu Bot, and it was short of memory on \(days == 1 ? "1 day" : "\(days) days") of the last week.",
        .notice))
  }
  if let memory = i.memory, memory.isShort {
    rows.append(
      .init(
        "memory", "short",
        "This Mac is short of memory. Xinu Bot answers; large parts such as the browser wait.",
        .notice))
  }
  if !i.openPorts.isEmpty {
    rows.append(
      .init(
        "ports", "open",
        "A part of Xinu Bot takes calls from other computers at \(i.openPorts.joined(separator: ", ")). "
          + "It should not. Stop Xinu Bot and report this.", .critical))
  }
  if i.locked {
    rows.append(
      .init("session", "locked", "This Mac is locked. What needs the screen waits.", .notice))
  }
  if !i.locked && !i.atScreen {
    rows.append(
      .init(
        "session", "behind",
        "Another account is at the screen of this Mac. Xinu Bot goes on. Whether it can use its own "
          + "screen then has not been measured.", .notice))
  }
  rows.append(addressRow(i))
  rows += i.permissions.compactMap { permissionRow($0, i) }
  rows += i.posture.compactMap(postureRow)
  for row in i.dates.rows where row.at - HostDates.notice <= i.now.millis {
    let when = Date(timeIntervalSince1970: Double(row.at) / 1000)
      .formatted(date: .abbreviated, time: .omitted)
    let verb = row.at <= i.now.millis ? "ended on" : "ends on"
    rows.append(
      .init(
        "dates", "near", "\(row.name) \(verb) \(when). \(row.action)", .fault,
        key: "\(row.kind) \(row.name)"))
  }
  rows += i.dates.notKnown.map { .init("dates.\($0)", "not_known", "\($0): not known.", .notice) }
  // Several may have one name, or that of a row above.
  // Where Xinu Host keeps the link, its own row says it.
  let reported = i.reported.filter {
    $0.component != diskComponent && ($0.component != "link" || i.link == nil)
  }
  // While a restore is under way both say so, and one sentence is enough.
  let daemon = daemonRow(i.daemon).sentence
  rows += reported.enumerated().map { reportedRow($1, key: "reported \($0)") }
    .filter { $0.component != "restore" || $0.sentence != daemon }
  return rows
}

private let diskComponent = "disk"

/// The one line of the menu while the disk has no room to spare.
public func diskLine(_ rows: [HealthRow]) -> String? {
  guard let row = rows.first(where: { $0.component == diskComponent }), row.weight != .fine else {
    return nil
  }
  return row.weight == .critical
    ? "The disk of this Mac is full. Health says more."
    : "The disk of this Mac is nearly full. Health says more."
}

extension HostMemory {
  /// The mark at which the daemon begins to give up its large parts (R-560).
  var isShort: Bool { pressure != 1 || freeBytes < 7 * 1024 * 1024 * 1024 }
}

func daemonRow(_ daemon: DaemonCondition) -> HealthRow {
  switch daemon {
  case .running: return .init("daemon", "ok", "Xinu Bot is running.", .fine)
  case .starting: return .init("daemon", "starting", "Xinu Bot is starting.", .notice)
  case .restoring:
    return .init("daemon", "restoring", "Xinu Bot is being brought back from a backup.", .notice)
  case .retrying:
    return .init("daemon", "retrying", "Xinu Bot ended and starts again soon.", .fault)
  case .silent:
    return .init(
      "daemon", "silent",
      "Xinu Bot runs but does not answer. Choose Stop Everything if it must not go on.", .critical)
  case .stopping: return .init("daemon", "stopping", "Xinu Bot is stopping.", .notice)
  case .stopIncomplete:
    return .init(
      "daemon", "stop_incomplete",
      "Stop is incomplete: something of Xinu Bot may still run. Restart the Mac and keep this "
        + "account logged out until you know why.", .critical)
  case .stopped:
    return .init("daemon", "stopped", "You stopped Xinu Bot. Start it from the menu.", .notice)
  case .down(let why): return .init("daemon", "down", why, .critical)
  case .restoreWaits(let why):
    return .init("daemon", "restore_waits", "\(why) Backup says what to do.", .critical)
  }
}

private func permissionRow(_ row: HelperNamespace, _ i: HealthInputs) -> HealthRow? {
  let component = "permission.\(row.name)"
  let name = namespaceTitle(row.name)
  if row.name == "apple.messages" && row.switchOn && row.permission == .ok {
    return .init(component, "ok", i.textsLeave ? Texting.works : Texting.row, .fine)
  }
  // Nothing is missing for a feature that the owner has not turned on.
  guard row.switchOn else { return nil }
  if row.permission == .ok || row.permission == .notNeeded {
    // Whether there is a folder, and a backup in it, only the daemon knows. It has a row of its own for that.
    let sentence =
      row.name == "backup" ? "Xinu Bot may use the backup folder." : "\(name) works."
    return .init(component, "ok", sentence, .fine)
  }
  if let last = i.lastGood[row.name], last != i.version {
    return .init(
      component, "lost_after_update",
      "\(name) lost its permission with the update. Needs you at the Mac: open Permissions in Xinu Host.",
      .fault)
  }
  return .init(
    component, "missing",
    "\(name) is off, because macOS does not allow it. Needs you at the Mac: open Permissions in Xinu Host.",
    .fault)
}

func addressRow(_ i: HealthInputs) -> HealthRow {
  if let link = i.link { return link.row }
  if i.address.isPublic {
    // Without a port in its name it stands at the usual one of the web.
    let port = i.address.name?.split(separator: ":").dropFirst().first ?? "443"
    return .init(
      "address", "public",
      "Anybody on the internet can reach Xinu Bot's port on this Mac. Your devices need only your private "
        + "network. Run this in Terminal, in the account that runs it: \(Posture.network) funnel --https=\(port) off",
      .critical)
  }
  if let name = i.address.name, let told = i.startedWith, told.name != name {
    return .init(
      "address", "changed",
      "This Mac has a new address on your private network. Quit Xinu Host and open it again.",
      .fault)
  }
  switch i.address.route {
  case .published:
    return .init(
      "address", "ok",
      "Your private network leads to this Mac. That a phone gets through shows once one is paired.",
      .fine)
  case .notPublished:
    guard let command = i.address.command else {
      return .init(
        "address", "no_port",
        "Your phone cannot reach this Mac yet. Another program uses the port \(i.address.port) of your "
          + "private network. Free it, then check again.", .fault)
    }
    return .init(
      "address", "not_published",
      "Your phone cannot reach this Mac yet. Run this in Terminal, in the account that runs the "
        + "private network: \(command)", .fault)
  case .entered(let name):
    return .init(
      "address", "entered",
      "Name saved, connection unverified. Your devices use \(name). Whether it leads to this Mac cannot "
        + "be checked from this account.",
      .notice)
  case .notKnown:
    return .init(
      "address", "unknown",
      "Whether your phone can reach this Mac could not be checked. Is the private network on? "
        + "If another account runs it, enter the name of this Mac in Setup.",
      .notice)
  }
}

private func postureRow(_ finding: PostureFinding) -> HealthRow? {
  guard finding.state != .ok else { return nil }
  let weight: HealthRow.Weight =
    finding.state == .unknown ? .notice : finding.critical ? .critical : .notice
  return .init(
    "posture.\(finding.check)", finding.state.rawValue, finding.sentence, weight)
}

/// Also one that a later part of the daemon adds: it brings its title and its sentence, and nothing here has to know it.
private func reportedRow(_ row: HealthComponent, key: String) -> HealthRow {
  let title = row.title.map { plainText($0).trimmingCharacters(in: .whitespaces) }.flatMap {
    $0.isEmpty ? nil : $0
  }
  if row.title == nil, row.detail == nil, let known = backupRow(row, key) { return known }
  let state = row.state.replacing("_", with: " ")
  let weight: HealthRow.Weight =
    switch row.state {
    case "ok": .fine
    case "starting", "unknown", "not_known": .notice
    case "broken", "critical": .critical
    default: .fault
    }
  let sentence =
    row.detail
    ?? {
      switch (row.component, row.state) {
      case ("disk", "degraded"): "The disk is nearly full. Xinu Bot answers your questions only."
      case ("disk", "critical"): "The disk is full. Xinu Bot starts nothing new."
      case ("audit", "broken"): "The record of actions does not check."
      default: title == nil ? "\(row.component): \(state)" : state
      }
    }()
  return .init(row.component, row.state, sentence, weight, key: key, title: title)
}

/// What the daemon says of the backups in a word, as a sentence. The window "Backup" has what to do.
private func backupRow(_ row: HealthComponent, _ key: String) -> HealthRow? {
  let (sentence, weight): (String, HealthRow.Weight)
  switch (row.component, row.state) {
  case ("backup", "ok"): (sentence, weight) = ("Backups work.", .fine)
  case ("backup", "running"): (sentence, weight) = ("A backup is being made.", .fine)
  case ("backup", "not_configured"):
    (sentence, weight) = ("There is no backup yet. Choose a place in Backup.", .notice)
  case ("backup", "late"): (sentence, weight) = ("No backup was made for two nights.", .fault)
  case ("backup", "destination_missing"):
    (sentence, weight) = ("The backup disk is not connected.", .fault)
  case ("backup", "destination_full"): (sentence, weight) = ("The backup disk is full.", .fault)
  case ("backup", "failed"):
    (sentence, weight) = ("The last backup did not work. It is tried again by itself.", .fault)
  case ("backup", "prune_pending"):
    (sentence, weight) = ("Older backups wait until a new one is good.", .notice)
  case ("backup", "superseded"):
    (sentence, weight) = (
      "Another Mac has taken over from this one. Stop Xinu Bot here.", .critical
    )
  case ("ledger", "ok"): (sentence, weight) = ("The list of what you deleted is whole.", .fine)
  case ("ledger", "behind"):
    (sentence, weight) = ("The backup disk does not know yet what you deleted last.", .notice)
  case ("ledger", "corrupt"):
    (sentence, weight) = ("The list of what you deleted was damaged and is made again.", .critical)
  case ("restore_test", "ok"): (sentence, weight) = ("The last backup was tried out.", .fine)
  case ("restore_test", "never"):
    (sentence, weight) = ("No backup was tried out yet.", .notice)
  case ("restore_test", "failed"):
    (sentence, weight) = ("The last backup did not open when it was tried out.", .fault)
  case ("restore_test", "drill_due"):
    (sentence, weight) = ("Try your recovery key from paper.", .notice)
  case ("restore", "none"): (sentence, weight) = ("Nothing is being restored.", .fine)
  case ("restore", "awaiting_owner"):
    (sentence, weight) = ("Read what the restore changed, in Backup.", .fault)
  case ("restore", "failed"):
    (sentence, weight) = ("The restore has stopped. Backup says why.", .critical)
  case ("restore", _):
    (sentence, weight) = ("Xinu Bot is being brought back from a backup.", .notice)
  default: return nil
  }
  return .init(row.component, row.state, sentence, weight, key: key)
}

public func namespaceTitle(_ name: String) -> String {
  switch name {
  case "apple.calendar": "Calendar"
  case "apple.contacts": "Contacts"
  case "apple.messages": "Messages"
  case "backup": "Backup folder"
  case "desktop": "Screen and pointer"
  case "files": "Folders you choose"
  case "node": "Other Macs"
  case AuthorityVerifier.textGrants: "Texts under a standing permission"
  case Switches.texting: "Sending texts, with a test text to yourself"
  default: name
  }
}

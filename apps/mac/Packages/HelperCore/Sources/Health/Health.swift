import Foundation
import XinuProtocol

/// A row of the health window: what it is, how it is, and one sentence for the owner.
public struct HealthRow: Sendable, Equatable, Identifiable {
  public enum Weight: Int, Sendable { case fine, notice, fault, critical }
  public let component: String
  public let state: String
  public let sentence: String
  public let weight: Weight
  public var id: String { component }
  public init(_ component: String, _ state: String, _ sentence: String, _ weight: Weight) {
    self.component = component
    self.state = state
    self.sentence = sentence
    self.weight = weight
  }
}

public enum DaemonCondition: Sendable, Equatable {
  /// It just said that it serves.
  case running
  case starting, retrying, stopping, stopped
  /// It runs and does not answer.
  case silent
  /// A Stop was asked for, and something may still run.
  case stopIncomplete
  /// Why, in one sentence.
  case down(String)
}

/// What texting is on this host. Spike E6 has not measured it, so the careful form is shown.
public enum Texting {
  public static let isMeasured = false
  public static let sentence =
    "Whether texts can be sent from this Mac has not been measured. Until then you send them yourself."
  public static let button = "Copy and open Messages"
}

/// Everything the rows are made of, read before with status calls only.
public struct HealthInputs: Sendable {
  /// False until the Mac was looked at once.
  public var isChecked = false
  public var daemon: DaemonCondition = .running
  public var restarted = false
  public var locked = false
  /// False while another account of this Mac is at the screen.
  public var atScreen = true
  public var signatureFault = false
  public var epoch: Int?
  public var daemonEpoch: Int?
  public var permissions: [HelperNamespace] = []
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
  public var now = Date()
  /// The rows the daemon knows: its modules, the disk, the audit chain, jobs, accounts.
  public var reported: [HealthComponent] = []
  public init() {}
}

public func healthRows(_ i: HealthInputs) -> [HealthRow] {
  var rows: [HealthRow] = []
  if i.signatureFault {
    rows.append(
      .init(
        "helper_signature", "mismatch",
        "A part of Xinu Bot does not match its signature. Actions on your Mac are off.", .critical))
  }
  switch i.daemon {
  case .running: rows.append(.init("daemon", "ok", "Xinu Bot is running.", .fine))
  case .starting: rows.append(.init("daemon", "starting", "Xinu Bot is starting.", .notice))
  case .retrying:
    rows.append(.init("daemon", "retrying", "Xinu Bot ended and starts again soon.", .fault))
  case .silent:
    rows.append(
      .init(
        "daemon", "silent",
        "Xinu Bot runs but does not answer. Choose Stop Everything if it must not go on.", .critical))
  case .stopping: rows.append(.init("daemon", "stopping", "Xinu Bot is stopping.", .notice))
  case .stopIncomplete:
    rows.append(
      .init(
        "daemon", "stop_incomplete",
        "Stop is incomplete: something of Xinu Bot may still run. Restart the Mac and keep this "
          + "account logged out until you know why.", .critical))
  case .stopped:
    rows.append(
      .init("daemon", "stopped", "You stopped Xinu Bot. Start it from the menu.", .notice))
  case .down(let why): rows.append(.init("daemon", "down", why, .critical))
  }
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
    rows.append(.init("dates", "near", "\(row.name) \(verb) \(when). \(row.action)", .fault))
  }
  rows += i.dates.notKnown.map { .init("dates.\($0)", "not_known", "\($0): not known.", .notice) }
  rows += i.reported.map(reportedRow)
  return rows
}

private func permissionRow(_ row: HelperNamespace, _ i: HealthInputs) -> HealthRow? {
  let component = "permission.\(row.name)"
  let name = namespaceTitle(row.name)
  if row.name == "apple.messages" && row.switchOn && row.permission == .ok {
    return .init(component, "ok", Texting.sentence, .fine)
  }
  // Nothing is missing for a feature that the owner has not turned on.
  guard row.switchOn else { return nil }
  if row.permission == .ok || row.permission == .notNeeded {
    return .init(component, "ok", "\(name) works.", .fine)
  }
  if let last = i.lastGood[row.name], last != i.version {
    return .init(
      component, "lost_after_update",
      "\(name) lost its permission with the update. Needs you at the Mac: click Grant.", .fault)
  }
  return .init(
    component, "missing",
    "\(name) is off, because macOS does not allow it. Needs you at the Mac: click Grant.", .fault)
}

func addressRow(_ i: HealthInputs) -> HealthRow {
  if let name = i.address.name, let told = i.startedWith, told.name != name {
    return .init(
      "address", "changed",
      "This Mac has a new address on your private network. Quit Xinu Host and open it again.",
      .fault)
  }
  switch i.address.route {
  case .published:
    return .init("address", "ok", "Your devices reach this Mac over your private network.", .fine)
  case .notPublished:
    return .init(
      "address", "not_published",
      "Your phone cannot reach this Mac yet. Run this in Terminal, in the account that runs the "
        + "private network: \(i.address.command)", .fault)
  case .entered(let name):
    return .init(
      "address", "entered",
      "Your devices use \(name). Whether it leads to this Mac cannot be checked from this account.",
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

private func reportedRow(_ row: HealthComponent) -> HealthRow {
  let weight: HealthRow.Weight =
    switch row.state {
    case "ok": .fine
    case "starting": .notice
    case "broken": .critical
    default: .fault
    }
  let sentence =
    row.detail
    ?? {
      switch (row.component, row.state) {
      case ("disk", "low"): "The disk is nearly full. No new work starts."
      case ("audit", "broken"): "The record of actions does not check."
      default: "\(row.component): \(row.state.replacing("_", with: " "))"
      }
    }()
  return .init(row.component, row.state, sentence, weight)
}

public func namespaceTitle(_ name: String) -> String {
  switch name {
  case "apple.calendar": "Calendar"
  case "apple.contacts": "Contacts"
  case "apple.messages": "Messages"
  case "apple.notes": "Notes"
  case "apple.reminders": "Reminders"
  case "backup": "Backup folder"
  case "cred": "Passwords for websites"
  case "desktop": "Screen and pointer"
  case "files": "Folders you choose"
  case "node": "Other Macs"
  case AuthorityVerifier.textGrants: "Texts under a standing permission"
  default: name
  }
}

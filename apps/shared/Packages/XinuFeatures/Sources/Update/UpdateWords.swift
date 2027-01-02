import Foundation
import XinuCards
import XinuProtocol
import XinuSync

/// What the page about updates says, made from what the Mac said and from the link to it.
struct UpdateLook: Equatable {
  enum Tone { case quiet, good, warn }
  /// What the owner can do here.
  enum Step: Equatable {
    case install(UpdateOffer)
    /// Signed now, and put in place in a quiet hour of the night.
    case tonight(UpdateOffer)
    case notTonight
    case back(UpdatePrevious)
    /// The newer version once more, while the one before waits. Nothing is lost with it, so it needs no signature.
    case again(String)
    /// The Mac app never replaces itself (L33, rule 16): the release opens in the browser.
    case release(URL)
  }

  var title: String
  var text: String?
  var tone: Tone = .quiet
  var isBusy = false
  var notes: String?
  var step: Step?
  /// What stands beside the main step while a newer version is there.
  var later: Step?
  /// The way back while nothing is wrong. It stands apart from the main step.
  var other: UpdatePrevious?
  /// When it was looked for a release, and what else is there that is old.
  var foot: String?
  /// What a way back would put aside.
  var added: String?
  /// What an earlier one has put aside.
  var asides: [Aside] = []

  struct Aside: Equatable, Identifiable {
    let id: String
    let title: String
    let text: String
  }

  /// Longer than this without a look nobody can say that nothing newer is there.
  static let looksOld: TimeInterval = 14 * 24 * 60 * 60

  /// `status` is what was read last, and may be older than the link says.
  static func now(
    _ status: UpdateStatus?, _ link: LinkState, releases: URL?, isPhone: Bool, at time: Date = .now
  ) -> UpdateLook {
    if case .tooOld(let side, let isProven) = link {
      return tooOld(side, isProven: isProven, releases: releases, isPhone: isPhone)
    }
    guard let status else {
      return link.takesUpdate
        ? UpdateLook(title: "Asking your Mac", isBusy: true) : silent
    }
    if let state = status.state, isMoving(state) { return moving(state, link) }
    guard link.takesUpdate else { return silent }
    if status.state?.state == .rescue { return rescue(status) }
    var look = page(status, link, at: time)
    if case .back(let previous)? = look.step { look.added = added(previous, at: time) }
    if let other = look.other { look.added = added(other, at: time) }
    // The daemon that waits answers nothing but this page and the way back.
    if link != .updateWaits { look.asides = (status.aside ?? []).map { aside($0, at: time) } }
    return look
  }

  private static func page(_ status: UpdateStatus, _ link: LinkState, at time: Date) -> UpdateLook {
    if link == .updateWaits || status.state?.state == .waitsForOwner { return waiting(status) }
    if let state = status.state, state.state == .trial {
      return trial(state, status, isPaused: link == .paused)
    }
    if let state = status.state, state.state == .tonight { return night(state, status, at: time) }
    return resting(status, at: time)
  }

  /// On the computer of another person: the owner agrees to a version, and that person puts it in place. Neither the
  /// quiet hour nor the way back is the owner's there.
  func hosted(by host: String, _ status: UpdateStatus?, _ ready: InstallationReady?) -> UpdateLook {
    guard let status, !isBusy else { return self }
    var look = self
    (look.later, look.other, look.added) = (nil, nil, nil)
    if status.state?.state == .trial { return look }
    guard let offer = status.available else {
      look.step = nil
      return look
    }
    look.title = "Version \(offer.version) is available"
    look.notes = offer.notes.isEmpty ? nil : offer.notes
    look.text =
      "Your bot runs \(status.current.version). Once you agree, a backup is made, and then \(host) puts the new version in place."
    (look.tone, look.step) = (.quiet, .install(offer))
    guard let ready, ready.version == offer.version else { return look }
    switch ready.state {
    case .saving:
      look.title = "Version \(offer.version) is being prepared"
      look.text = "A backup is made first. That takes a few minutes."
      (look.isBusy, look.step) = (true, nil)
    case .ready:
      if ready.reason == "not_reached" {
        look.title = "Waiting for a connection"
        look.text = "Your approval is saved. Your bot will check the update again in a minute."
        (look.tone, look.step) = (.quiet, nil)
        return look
      }
      look.title = "Version \(offer.version) can come"
      look.text = "You agreed, and the backup is made. \(host) puts it in place next."
      (look.tone, look.step) = (.good, nil)
    case .failed:
      look.tone = .warn
      look.text = [
        "It could not be prepared.", ready.reason.map(Self.reason),
        "Nothing has changed. You can agree once more.",
      ].compactMap(\.self).joined(separator: " ")
    case .unknown: break
    }
    return look
  }

  private static func added(_ previous: UpdatePrevious, at time: Date) -> String? {
    guard let from = previous.dataFrom else { return nil }
    let since = Words.moment(Date(millis: from), now: time)
    let came = previous.added.flatMap(count).map { "\(since): \($0)" } ?? since
    return
      "If you go back, your Mac puts aside what came since \(came). The version before cannot read it. It stays on your Mac until you delete it."
  }

  private static func aside(_ aside: UpdateAside, at time: Date) -> Aside {
    let version = aside.from.map { " by version \($0)" } ?? ""
    let holds = count(aside.added).map { " More than your data of now it has \($0)." } ?? ""
    let purged =
      aside.holdsPurged == true
      ? " Something that you deleted for good since then may still be in it." : ""
    return Aside(
      id: aside.id, title: "Put aside \(Words.moment(Date(millis: aside.at), now: time))",
      text:
        "Your data as it was left\(version), \(Int64(aside.size).formatted(.byteCount(style: .file))) on your Mac.\(holds)\(purged)"
    )
  }

  /// Nothing when nobody could count, and when nothing came.
  private static func count(_ added: UpdateAdded) -> String? {
    let kinds: [(Int?, String, String)] = [
      (added.messages, "message", "messages"), (added.files, "file", "files"),
      (added.vault, "vault item", "vault items"),
      (added.house, "device of your home", "devices of your home"),
      (added.devices, "paired device", "paired devices"),
    ]
    let parts = kinds.compactMap { number, one, more in
      number.flatMap { $0 > 0 ? "\($0) \($0 == 1 ? one : more)" : nil }
    }
    return parts.isEmpty ? nil : parts.formatted(.list(type: .and))
  }

  static func isMoving(_ state: UpdateState) -> Bool {
    [.checking, .verified, .installing].contains(state.state)
  }

  private static let silent = UpdateLook(
    title: "Cannot reach your Mac", text: "Updates show up here as soon as it answers.",
    tone: .warn)

  /// Rule 10: one page that says which side to update.
  private static func tooOld(
    _ side: LinkState.TooOld, isProven: Bool, releases: URL?, isPhone: Bool
  ) -> UpdateLook {
    // Only a host that proved who it is still takes a Stop and a No.
    let rest =
      isProven
      ? "Until then you can read, stop and deny here. What you write is kept and sent later."
      : "Until then you can read."
    switch side {
    case .app:
      return UpdateLook(
        title: "Update this app",
        text: isPhone
          ? "Xinu Bot on your Mac is newer than this app understands. Install the newest version of the app. \(rest)"
          : "Xinu Bot on your bot’s computer is newer than this app understands. Sign in to get the approved Mac app from its draft, or ask the person who set it up. \(rest)",
        tone: .warn, step: isPhone ? nil : releases.map(Step.release))
    case .daemon:
      return UpdateLook(
        title: "Update Xinu Bot on your Mac",
        text:
          "This app is newer than Xinu Bot on your Mac understands, so it cannot be updated from here. Install the newest release there. \(rest)",
        tone: .warn)
    }
  }

  private static func moving(_ state: UpdateState, _ link: LinkState) -> UpdateLook {
    let version = state.version.map { "version \($0)" } ?? "the new version"
    let text =
      link.takesUpdate
      ? state.state == .installing
        ? "Your bots are paused and come back by themselves. You can close this page."
        : "Your bots go on meanwhile and pause only for the change itself. You can close this page."
      : "Your Mac restarts Xinu Bot now, so it does not answer for a few minutes. If the new version does not come up, the one before returns."
    let title =
      switch state.state {
      case .checking: "Checking \(version)"
      case .verified: "Making a copy of your data"
      default: "Installing \(version)"
      }
    return UpdateLook(title: title, text: text, isBusy: true)
  }

  /// The bots work on it. It stays when they have done so for ten minutes.
  private static func trial(_ state: UpdateState, _ status: UpdateStatus, isPaused: Bool)
    -> UpdateLook
  {
    let rest =
      status.noPrevious == .vaultKey
      ? "You can no longer go back to the version before, as your vault has a new key that its data does not know."
      : "If it falls before that, the version before returns by itself."
    return UpdateLook(
      title: "\(state.version.map { "Version \($0)" } ?? "The new version") is being tried",
      text: isPaused
        ? "Your bots are paused, so the trial waits for them. Once you let them go on, it stays after ten minutes without a fault. \(rest)"
        : "Your bots are at work on it. After ten minutes without a fault it stays. \(rest)",
      other: status.previous)
  }

  /// The owner has signed, and nothing is asked of them any more.
  private static func night(_ state: UpdateState, _ status: UpdateStatus, at time: Date)
    -> UpdateLook
  {
    let from = state.from.map { Date(millis: $0) }.flatMap { $0 > time ? $0 : nil }
    let hour = from.map { " after \($0.formatted(date: .omitted, time: .shortened))" } ?? ""
    var look = UpdateLook(
      title: "\(state.version.map { "Version \($0)" } ?? "The new version") comes tonight",
      text:
        "Your Mac puts it in place in a quiet hour\(hour), when no bot is at work. If there is no quiet hour, nothing changes and you are told.",
      tone: .good, notes: status.available.flatMap { $0.notes.isEmpty ? nil : $0.notes },
      step: status.available.map(Step.install))
    look.later = .notTonight
    return look
  }

  /// What the entry of this page says while something waits here for the owner. Otherwise nothing.
  static func waits(_ status: UpdateStatus?) -> String? {
    guard let status else { return nil }
    switch status.state?.state {
    case .waitsForOwner, .rescue: return "Xinu Bot needs you"
    case .tonight, .checking, .verified, .installing, .trial: return nil
    default:
      guard status.ways == .ready else { return nil }
      return status.available.map { "Version \($0.version) is there" }
    }
  }

  /// Nothing but this page answers.
  private static func rescue(_ status: UpdateStatus) -> UpdateLook {
    let code = status.state?.reason
    let why =
      code == "disk_low"
      ? "The disk of your Mac is full, so make room on it." : code.map(reason) ?? ""
    return UpdateLook(
      title: "Xinu Bot does not come up",
      text: [
        why,
        "Your bots are stopped, and your data stays as it is. Your Mac tries again by itself, with longer and longer pauses.",
      ].filter { !$0.isEmpty }.joined(separator: " "),
      tone: .warn)
  }

  private static func waiting(_ status: UpdateStatus) -> UpdateLook {
    let version = status.state?.version.map { "Version \($0)" } ?? "The new version"
    var look = UpdateLook(
      title: "\(version) did not come up",
      text:
        "It had already changed your data, so nothing was switched back without you. Your bots are stopped until you go back.",
      tone: .warn, step: status.previous.map(Step.back))
    if let again = status.again {
      look.text =
        "It had already changed your data, so nothing was switched back without you. Your bots are stopped until you choose. If you try it again, nothing is lost."
      (look.step, look.other) = (.again(again), status.previous)
    }
    return look
  }

  private static func resting(_ status: UpdateStatus, at time: Date) -> UpdateLook {
    var look = UpdateLook(title: "Version \(status.current.version)", other: status.previous)
    let last = status.checkedAt.map { Date(millis: $0) }
    if let offer = status.available {
      look.title = "Version \(offer.version) is available"
      look.notes = offer.notes.isEmpty ? nil : offer.notes
      look.text = "Your Mac runs \(status.current.version). Nothing is downloaded before you sign."
      if status.ways == .ready { (look.step, look.later) = (.install(offer), .tonight(offer)) }
    } else if let last, time.timeIntervalSince(last) < looksOld {
      look.text = "This is the newest version."
      look.tone = .good
    } else {
      look.text =
        last == nil
        ? "Your Mac has not looked for a newer version yet."
        : "Your Mac could not look for a newer version for more than two weeks, so nobody knows whether there is one."
      look.tone = last == nil ? .quiet : .warn
    }
    look.foot = foot(status, last, time)
    switch status.ways {
    case .noUpdater:
      look.other = nil
      look.text =
        "Your Mac has no part that may put a new version in place. Run the installer there once, as an administrator, with the name of the account of Xinu Bot."
      look.tone = .warn
    case .noSource:
      look.text =
        "Private updates could not be checked. On the Mac, open Xinu Host, then Setup and Private Updates."
      look.tone = .warn
    default: break
    }
    if let state = status.state, let said = ended(state) {
      look.text = [said, look.text].compactMap(\.self).joined(separator: " ")
      if state.reason != nil { look.tone = .warn }
    }
    return look
  }

  private static func foot(_ status: UpdateStatus, _ last: Date?, _ time: Date) -> String? {
    var lines = last.map { ["Last looked: \(Words.moment($0, now: time))."] } ?? []
    if let updater = status.updater, updater != status.current.version {
      lines.append(
        "The part that puts versions in place is still \(updater). Only the installer at your Mac changes it."
      )
    }
    return lines.isEmpty ? nil : lines.joined(separator: " ")
  }

  /// How the last update ended, when it did not stay.
  private static func ended(_ state: UpdateState) -> String? {
    let version = state.version.map { "Version \($0)" } ?? "The last update"
    let why = state.reason.map(reason) ?? ""
    return switch state.state {
    case .wentBack where state.reason == nil:
      "You went back from \(state.version.map { "version \($0)" } ?? "the last update")."
    case .wentBack: "\(version) did not stay, and the one before runs again. \(why)"
    case .refused: "\(version) was not installed. \(why)"
    default: nil
    }
  }

  static func reason(_ code: String) -> String {
    switch code {
    case "not_reached": "The place where releases lie could not be reached."
    case "withdrawn": "This build is no longer available. Your current version is still running."
    case "no_release": "What lies there is no release of Xinu Bot."
    case "wrong_digest": "The download was not the build that you signed for."
    case "no_provenance":
      "Nothing proved who had built the download. If every new version is refused like this, an administrator has to install the next one at your Mac."
    case "bad_signature": "The download was not signed as Xinu Bot, or it was changed."
    case "not_newer": "It was not newer than what runs."
    case "macos_old": "It needs a newer macOS than the one on your Mac."
    case "not_signed": "Your signature was not on this build."
    case "updater_missing": "Your Mac has no part that may put it in place."
    case "disk_low": "There was no room for it and for the copy of your data."
    case "backup_failed": "The backup before it did not work."
    case "snapshot_failed": "The copy of your data could not be made."
    case "not_placed": "It could not be put in its place."
    case "interrupted": "It was interrupted before anything was replaced."
    case "gone": "Somebody took Xinu Host away from its place on your Mac."
    case "not_good": "It did not come up, or it fell while your bots worked on it."
    case "signature_late": "Your signature came too late to be used. Sign once more."
    case "no_login_item":
      "macOS does not start Xinu Host at login, so nothing would start it afterwards. Allow it at your Mac first: System Settings, General, Login Items."
    case "by_hand": "Somebody installed another build at your Mac, and that one stays."
    case "no_previous": "The version before is not on your Mac any more."
    case "no_copy":
      "The copy of your data from before the update is not whole, and the version before cannot read what is there now."
    case "not_restored": "Your data from before the update could not be put back yet."
    case "falls": "It falls each time it starts."
    case "no_quiet": "There was no quiet hour in the night."
    case "order_gone": "Xinu Host was started again in between, so it no longer had your signature."
    case "power": "Your Mac went off in the middle of it."
    default: ""
    }
  }
}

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
    case back(UpdatePrevious)
    /// The Mac app never replaces itself (L33, rule 16): the release opens in the browser.
    case release(URL)
  }

  var title: String
  var text: String?
  var tone: Tone = .quiet
  var symbol = "checkmark.circle"
  var isBusy = false
  var notes: String?
  var step: Step?
  /// The way back while nothing is wrong. It stands apart from the main step.
  var other: UpdatePrevious?

  /// `status` is what was read last, and may be older than the link says.
  static func now(_ status: UpdateStatus?, _ link: LinkState, releases: URL?, isPhone: Bool)
    -> UpdateLook
  {
    if case .tooOld(let side, _) = link {
      return tooOld(side, releases: releases, isPhone: isPhone)
    }
    guard let status else {
      return link.takesUpdate
        ? UpdateLook(title: "Asking your Mac", isBusy: true) : silent
    }
    if let state = status.state, isMoving(state) { return moving(state, link) }
    guard link.takesUpdate else { return silent }
    if link == .updateWaits || status.state?.state == .waitsForOwner { return waiting(status) }
    return resting(status)
  }

  static func isMoving(_ state: UpdateState) -> Bool {
    [.checking, .verified, .installing].contains(state.state)
  }

  private static let silent = UpdateLook(
    title: "Cannot reach your Mac", text: "Updates show up here as soon as it answers.",
    tone: .warn, symbol: "moon.zzz")

  /// Rule 10: one page that says which side to update.
  private static func tooOld(_ side: LinkState.TooOld, releases: URL?, isPhone: Bool) -> UpdateLook
  {
    let rest = "Until then you can read, stop and deny here. What you write is kept and sent later."
    switch side {
    case .app:
      return UpdateLook(
        title: "Update this app",
        text: isPhone
          ? "Xinu Bot on your Mac is newer than this app understands. Install the newest version of the app. \(rest)"
          : "Xinu Bot on your bot’s computer is newer than this app understands. Download the newest version of the app and put it in place. \(rest)",
        tone: .warn, symbol: "arrow.down.app", step: isPhone ? nil : releases.map(Step.release))
    case .daemon:
      return UpdateLook(
        title: "Update Xinu Bot on your Mac",
        text:
          "This app is newer than Xinu Bot on your Mac understands, so it cannot be updated from here. Install the newest release there. \(rest)",
        tone: .warn, symbol: "desktopcomputer.trianglebadge.exclamationmark")
    }
  }

  private static func moving(_ state: UpdateState, _ link: LinkState) -> UpdateLook {
    let version = state.version.map { "version \($0)" } ?? "the new version"
    let text =
      link.takesUpdate
      ? "Your bots are paused and come back by themselves. You can close this page."
      : "Your Mac restarts Xinu Bot now, so it does not answer for a few minutes. If the new version does not come up, the one before returns."
    let title =
      switch state.state {
      case .checking: "Checking \(version)"
      case .verified: "Making a copy of your data"
      default: "Installing \(version)"
      }
    return UpdateLook(title: title, text: text, symbol: "arrow.down.circle", isBusy: true)
  }

  private static func waiting(_ status: UpdateStatus) -> UpdateLook {
    let version = status.state?.version.map { "Version \($0)" } ?? "The new version"
    return UpdateLook(
      title: "\(version) did not come up",
      text:
        "It had already changed your data, so nothing was switched back without you. Your bots are stopped until you go back.",
      tone: .warn, symbol: "exclamationmark.triangle", step: status.previous.map(Step.back))
  }

  private static func resting(_ status: UpdateStatus) -> UpdateLook {
    var look = UpdateLook(title: "Version \(status.current.version)", other: status.previous)
    if let offer = status.available {
      look.title = "Version \(offer.version) is available"
      look.symbol = "arrow.down.circle"
      look.notes = offer.notes.isEmpty ? nil : offer.notes
      look.text = "Your Mac runs \(status.current.version). Nothing is downloaded before you sign."
      if status.ways == .ready { look.step = .install(offer) }
    } else if status.checkedAt != nil {
      look.text = "This is the newest version."
      look.tone = .good
    }
    switch status.ways {
    case .noUpdater:
      look.other = nil
      look.text =
        "This Mac has no part that may put a new version in place. Run the installer there once, as an administrator, with the name of the account of Xinu Bot."
      look.tone = .warn
    case .noSource:
      look.text =
        "This build of Xinu Bot does not know where its releases lie, so it looks for none."
      look.tone = .warn
    default: break
    }
    if let last = status.state, let said = ended(last) {
      look.text = [said, look.text].compactMap(\.self).joined(separator: " ")
      if last.reason != nil { look.tone = .warn }
    }
    return look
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
    case "no_release": "What lies there is no release of Xinu Bot."
    case "wrong_digest": "The download was not the build that you signed for."
    case "no_provenance": "Nothing proved who had built the download."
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
    case "not_good": "It did not come up."
    case "power": "Your Mac went off in the middle of it."
    default: ""
    }
  }
}

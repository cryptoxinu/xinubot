import Foundation
import Look
import XinuCompat
import XinuProtocol
import XinuSync

extension TryOutKind {
  /// A Mac that did not say it is taken for one whose bots answer: nobody is told then that nothing leaves it.
  init(_ status: TryStatus?) {
    self.init(
      version: status?.version,
      limit: status?.model == false ? nil : Money.words(status?.limitMicro ?? 1_000_000))
  }
}

/// What the card about the try-out says and offers, as the Mac has it now (R-569).
struct TryOutLook: Equatable {
  enum Step: Equatable {
    case make
    case startAgain(String)
    case open
  }

  /// One paragraph each.
  var lines: [String]
  var step: Step?
  /// Which copy this is said of.
  var id: String?
  /// Whether the owner is asked if its bots may answer, and for how much.
  var limit: String?
  /// The version that is offered, which can be tried here before it is installed.
  var offered: String?
  /// Whether the next look comes soon, as something is under way.
  var isMoving = false
  var canDelete = false
  /// It did not go as asked.
  var warns = false

  /// `runs`: the version at the Mac. `offered`: the one that could be installed there.
  static func now(
    _ status: TryStatus, end: TryOutEnd?, runs: String? = nil, offered: String? = nil
  ) -> TryOutLook? {
    var look = made(of: status, end: end, runs: runs, offered: offered)
    look?.id = status.id
    return look
  }

  private static func made(
    of status: TryStatus, end: TryOutEnd?, runs: String?, offered: String?
  ) -> TryOutLook? {
    let limit = Money.words(status.limitMicro)
    /// It is another one than the bots have.
    let newer = runs == nil || status.version == runs ? nil : status.version
    switch status.state {
    // This version makes none, so nothing is said of it.
    case .off: return nil
    case .removing:
      return TryOutLook(
        lines: [
          "Your Mac deletes the try-out. Until all of it is gone, a new one cannot be made.",
          status.fault.map(said),
        ].compactMap(\.self), isMoving: true, warns: status.fault != nil)
    case .none:
      let why = status.fault.map(said) ?? (end == .gone ? "The try-out is over." : nil)
      return TryOutLook(
        lines: [
          why,
          "A copy of your bots, made now, to try things with. It cannot send, buy or open anything, and nothing in it reaches your bots. If its bots may answer, what they are asked goes to your models, and to nobody else.",
          "What you write in it is gone when you end it, and after 7 days at the latest.",
        ].compactMap(\.self),
        step: .make, limit: limit, offered: offered, warns: status.fault != nil)
    case .making:
      return TryOutLook(
        lines: [
          newer.map {
            "Your Mac fetches version \($0), checks it and makes the copy. That can take a while."
          } ?? "Your Mac makes the copy. That can take a few minutes."
        ], isMoving: true, canDelete: true)
    case .on where end == .cameLater:
      return TryOutLook(
        lines: [
          "This \(Compat.deviceWord) came after the try-out was made, so it has no part in it. Delete it and make a new one."
        ], canDelete: true, warns: true)
    case .on:
      return TryOutLook(
        lines: [
          newer.map {
            "A copy of your bots runs with version \($0). Your bots still have \(runs ?? ""). \(stays(status))"
          } ?? "A copy of your bots is there. \(stays(status))",
          money(status),
        ],
        step: .open, canDelete: true)
    case .stopped:
      return TryOutLook(
        lines: [
          newer.flatMap { status.fault == .notUp ? unfit($0) : nil }
            ?? status.fault.map(said) ?? "The try-out stands still.",
          "What was said in it is still there. \(stays(status))",
        ], step: status.id.map(Step.startAgain), canDelete: true, warns: status.fault != nil)
    // An app of now does not know what a later Mac means by it.
    case .unknown: return nil
    }
  }

  /// It is what a try-out of a new version is for.
  private static func unfit(_ version: String) -> String {
    "Version \(version) did not start on the copy. Do not install it, and wait for the next one."
  }

  private static func stays(_ status: TryStatus) -> String {
    guard let ends = status.endsAt else { return "It goes by itself after 7 days." }
    let day = Date(millis: ends).formatted(
      Date.FormatStyle(locale: Locale(identifier: "en")).weekday(.wide).day().month(.wide))
    return "It goes by itself on \(day)."
  }

  private static func money(_ status: TryStatus) -> String {
    guard status.model == true else { return "Its bots do not answer. You can look around." }
    let (spent, limit) = (Money.words(status.spentMicro ?? 0), Money.words(status.limitMicro))
    return
      "Its bots have used \(spent) of \(limit). That does not count toward your limit for the month."
  }

  private static func said(_ fault: TryFault) -> String {
    switch fault {
    case .noRoom: "There is not enough free space on your Mac for a copy."
    case .noMemory:
      "Other work on your Mac needs its memory. Try again when that is done."
    case .purgeRunning:
      "Something is being deleted for good right now. Try again when that is done."
    case .notUp: "The copy was made and did not start. Your bots are fine."
    case .fell: "The try-out stopped by itself. Your bots are fine."
    case .notReached: "Your Mac could not fetch the new version. Try again later."
    case .notOurs:
      "What your Mac fetched is not a version of ours, so it was not started. Your bots are fine."
    case .macosOld: "The new version needs a newer macOS on your Mac."
    case .failed, .unknown: "The copy could not be made. Your bots are fine."
    }
  }
}

import Foundation
import XinuCompat
import XinuProtocol
import XinuSync

/// What the card about the try-out says and offers, as the Mac has it now (R-569).
struct TryOutLook: Equatable {
  enum Step: Equatable { case make, startAgain, open }

  /// One paragraph each.
  var lines: [String]
  var step: Step?
  /// Whether the owner is asked if its bots may answer, and for how much.
  var limit: String?
  var canDelete = false
  /// It did not go as asked.
  var warns = false

  static func now(_ status: TryStatus, end: TryOutEnd?) -> TryOutLook? {
    let limit = Money.words(status.limitMicro)
    switch status.state {
    case .none:
      let why = status.fault.map(said) ?? (end == .gone ? "The try-out is over." : nil)
      return TryOutLook(
        lines: [
          why,
          "A copy of your bots, made now, to try things with. It cannot send, buy or open anything, and nothing in it reaches your bots.",
          "What you write in it is gone when you end it, and after 7 days at the latest.",
        ].compactMap(\.self),
        step: .make, limit: limit, warns: status.fault != nil)
    case .making:
      return TryOutLook(
        lines: ["Your Mac makes the copy. That can take a few minutes."], canDelete: true)
    case .on where end == .cameLater:
      return TryOutLook(
        lines: [
          "This \(Compat.deviceWord) came after the try-out was made, so it has no part in it. Delete it and make a new one."
        ], canDelete: true, warns: true)
    case .on:
      return TryOutLook(
        lines: ["A copy of your bots is there. \(stays(status))", money(status)],
        step: .open, canDelete: true)
    case .stopped:
      return TryOutLook(
        lines: [
          status.fault.map(said) ?? "The try-out stands still.",
          "What was said in it is still there. \(stays(status))",
        ], step: .startAgain, canDelete: true, warns: status.fault != nil)
    // An app of now does not know what a later Mac means by it.
    case .unknown: return nil
    }
  }

  private static func stays(_ status: TryStatus) -> String {
    guard let ends = status.endsAt else { return "It goes by itself after 7 days." }
    let day = ends.date.formatted(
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
    case .purgeRunning:
      "Something is being deleted for good right now. Try again when that is done."
    case .notUp: "The copy was made and did not start. Your bots are fine."
    case .fell: "The try-out stopped by itself. Your bots are fine."
    case .failed, .unknown: "The copy could not be made. Your bots are fine."
    }
  }
}

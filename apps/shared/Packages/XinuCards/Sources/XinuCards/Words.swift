import Foundation
import XinuCompat
import XinuProtocol
import XinuStore
import XinuSync
import XinuVerify

/// What the app says in more than one place.
public enum Words {
  public static func kind(_ kind: String) -> String {
    switch CardKind(rawValue: kind) {
    case .text: "Note"
    case .question: "Question"
    case .draft: "Draft"
    case .approval: "Approval"
    case .file: "File"
    case .progress: "Progress"
    case .table: "Table"
    case .trip: "Trip"
    case .view: "Made for you"
    case .digest: "Digest"
    case .challenge: "Check on a website"
    case .signIn: "Sign-in"
    case .proposal: "Suggestion"
    case .grantRenewal: "Renewal"
    case .notice: "Notice"
    case .modelPicker: "Model"
    case .mandate: "Work without asking"
    case .reminder: "Reminder"
    case .files: "Found files"
    case .house: "House"
    case .errand: "Form"
    case .call: "Call"
    case .screenHelp: "Help at the computer"
    case .redactReview: "Places to black out"
    case .fileHandoff: "A file for you"
    case .document: "Document"
    case .find: "Noticed for you"
    case .secretForm: "For the vault"
    case .unknown:
      kind.hasPrefix("unreadable:") ? Self.kind(String(kind.dropFirst(11))) : "New kind of card"
    }
  }

  /// The labels of a thread that matter to a reader.
  public static func labels(_ labels: Labels?) -> [String] {
    guard let labels else { return [] }
    var words = labels.spaces.map(space)
    if labels.private { words.append("Private") }
    if labels.untrusted { words.append("Has text from outside") }
    return words
  }

  public static func space(_ slug: Slug) -> String {
    slug.split(separator: "-").map { $0.prefix(1).uppercased() + $0.dropFirst() }
      .joined(separator: " ")
  }

  /// "55 minutes left", or "55 min left" where the room is small.
  public static func timeLeft(until end: Date, now: Date, isShort: Bool = false) -> String? {
    let left = end.timeIntervalSince(now)
    guard left > 0 else { return nil }
    if left < 60 { return isShort ? "Under 1 min left" : "Less than a minute left" }
    let time = Duration.seconds(left).formatted(
      .units(
        allowed: [.days, .hours, .minutes], width: isShort ? .abbreviated : .wide,
        maximumUnitCount: 1))
    return "\(time) left"
  }

  /// "4:12 left" in the last ten minutes, before that as the short form.
  public static func countdown(until end: Date, now: Date) -> String? {
    let left = end.timeIntervalSince(now)
    guard left > 0, left < 10 * 60 else { return timeLeft(until: end, now: now, isShort: true) }
    return "\(Duration.seconds(left.rounded(.down)).formatted(.time(pattern: .minuteSecond))) left"
  }

  /// The hour today, and the day too when it was earlier.
  public static func moment(_ date: Date, now: Date) -> String {
    let calendar = Calendar.current
    if calendar.isDate(date, inSameDayAs: now) {
      return date.formatted(date: .omitted, time: .shortened)
    }
    let day = Date.FormatStyle.dateTime.day().month(.abbreviated).hour().minute()
    return date.formatted(
      calendar.isDate(date, equalTo: now, toGranularity: .year) ? day : day.year())
  }

  /// Inside a sentence: "at 9:12", "on 12 Dec, 9:12".
  public static func at(_ date: Date, now: Date) -> String {
    (Calendar.current.isDate(date, inSameDayAs: now) ? "at " : "on ") + moment(date, now: now)
  }

  /// How a list says when: the hour today, then "Yesterday", the day of the week, and the date.
  public static func when(_ date: Date, now: Date) -> String {
    let calendar = Calendar.current
    if calendar.isDate(date, inSameDayAs: now) {
      return date.formatted(date: .omitted, time: .shortened)
    }
    if let day = day(date, now) { return day }
    let format = Date.FormatStyle.dateTime.day().month(.abbreviated)
    return date.formatted(
      calendar.isDate(date, equalTo: now, toGranularity: .year) ? format : format.year())
  }

  /// "Today 8:00", over what was said then.
  public static func stamp(_ date: Date, now: Date) -> String {
    let isToday = Calendar.current.isDate(date, inSameDayAs: now)
    return
      "\(isToday ? "Today" : when(date, now: now)) \(date.formatted(date: .omitted, time: .shortened))"
  }

  /// Nil for today and for what is a week ago or more.
  private static func day(_ date: Date, _ now: Date) -> String? {
    let calendar = Calendar.current
    let days =
      calendar.dateComponents(
        [.day], from: calendar.startOfDay(for: date), to: calendar.startOfDay(for: now)
      ).day ?? 0
    if days == 1 { return "Yesterday" }
    return (2..<7).contains(days) ? date.formatted(.dateTime.weekday(.wide)) : nil
  }

  // MARK: Failures

  public static func problem(_ error: any Error) -> String {
    switch error {
    case OutboxError.full:
      "Too many things wait to be sent. Try again when your Mac can be reached."
    case WorkspaceError.tooLarge: "Too large for Xinu Bot (50 MB). Share a link instead."
    case WorkspaceError.messageTooLong(let limit): tooLong(limit)
    case WorkspaceError.cannotApprove:
      "This \(Compat.deviceWord) cannot approve now. “This \(Compat.deviceWord)” under You says why."
    case WorkspaceError.onlyTryOut: "This is a try-out. Nobody signs here, and nothing was done."
    case WorkspaceError.notSigned: "You did not sign. Nothing was done."
    case WorkspaceError.notOpened: "Xinu Bot has not seen that it is you. Nothing was done."
    case WorkspaceError.askedNoLonger:
      "This was answered or changed in the meantime. Nothing was done."
    case let problem as VaultProblem: vault(problem)
    case WorkspaceError.wrongBytes, is VerifyError:
      "What came back is not what was asked for. Nothing was done."
    // The Mac says here how to go on, and only it knows.
    case DaemonError.refused(let body)
    where [.needsDevice, .vaultUnavailable].contains(body.code) && !body.message.isEmpty
      && !MarkedText.hasMarks(body.message):
      body.message
    case DaemonError.refused(let body)
    where (body.isNotYoursYet || body.restsFirst) && !body.message.isEmpty
      && !MarkedText.hasMarks(body.message):
      body.message + "."
    case DaemonError.refused(let body) where body.restsFirst:
      "What you had switched off is being switched off again. Try again in a minute."
    case DaemonError.refused(let body) where body.countsLater: countsLater
    case DaemonError.refused(let body) where body.waitsForUpdate: vault(.updateFirst)
    case DaemonError.refused(let body) where body.asksToReadRestore:
      "Your Mac came back from a backup. First read what that changed."
    case DaemonError.refused(let body) where body.waitsForDevices:
      "Your bots wait for your other devices. Pair each of them again, or remove it, and try once more."
    case DaemonError.refused(let body) where body.exportRefusal != nil:
      body.exportRefusal.map(export) ?? refusal(body.code)
    case DaemonError.refused(let body): body.maxBytes.map(tooLong) ?? refusal(body.code)
    case DaemonError.notVerified:
      "This host did not prove that it is your Mac. Nothing was sent."
    case DaemonError.tooOld(.daemon): refusal(.daemonTooOld)
    case DaemonError.tooOld: "This app and your bot’s computer have to be updated first."
    case HouseError.notSent: "Not sent: no way to the server."
    // It left, so nobody may say that nothing was done.
    case HouseError.noWord: "Not known whether it was done."
    case is NoWord: "Your Mac did not answer. It is not known whether this was done."
    case HouseError.refused(let code): refusal(code)
    case TransportError.noInternet:
      "This \(Compat.deviceWord) is offline. Nothing was done."
    case TransportError.signInPage: "This network wants you to sign in first. Nothing was done."
    case TransportError.unreachable: "Your Mac cannot be reached from here. Nothing was done."
    case is TransportError, is DaemonError: "Cannot reach your bot’s computer. Nothing was done."
    default: "That did not work. Nothing was done."
    }
  }

  public static func export(_ refusal: ErrorBody.ExportRefusal) -> String {
    switch refusal {
    case .running: "Another export is not over yet. Save it or end it first."
    case .otherRecovery: "Your recovery key was changed a moment ago. Try once more."
    case .restore: "Your Mac came back from a backup. First let your bots go on."
    case .notReady:
      "Something was deleted for good in the meantime, and the file you saved may still have it. Delete that file. A new one is being made."
    case .otherFile: "The file was not saved whole. Save it once more."
    }
  }

  private static func vault(_ problem: VaultProblem) -> String {
    switch problem {
    case .notYet:
      "You can open this here once your recovery key works for the vault too. Until then your Mac keeps it."
    case .noRecoveryKey:
      "Make your recovery key in Xinu Host on your Mac first. Without it nothing could open your vault again if you lost this \(Compat.deviceWord)."
    case .cannotOpen:
      "This \(Compat.deviceWord) cannot open the vault yet. Let it in on another device that can."
    case .closed:
      "Nothing opens your vault any more: no device and no recovery key. “Who can open it” in the vault says how to go on."
    case .notReady: "The vault on your Mac does not answer right now. Try again in a moment."
    case .needsLink: "This needs a connection to your Mac. Nothing was done."
    case .changed: "This changed since you opened it. Look at it again."
    case .updateFirst: "This can be changed once the update has settled."
    case .broken: "This does not open. Nothing was shown."
    case .another:
      "Your Mac keeps something else under this name, so nothing was allowed. Remove it and add it again."
    case .unproven:
      "This \(Compat.deviceWord) was paired before your Mac could prove which devices are yours. Pair it again, then try once more."
    case .notTheMac: "This does not come from your Mac. Nothing was done."
    case .renamed(let name):
      name.isEmpty
        ? "This had no name when it was kept. Look at it, and allow it if it is the right one."
        : "This was kept as “\(name)”. Allow it if that is the right one."
    }
  }

  /// What was signed is kept. The daemon says it with the same words.
  public static let countsLater = "This counts as soon as Xinu Host answers."

  public static func tooLong(_ limit: Int) -> String {
    "This is too long for one message (\(Int64(limit).formatted(.byteCount(style: .file))) at most). Send it in parts or as a file."
  }

  public static func refusal(_ code: ErrorCode) -> String {
    switch code {
    case .conflict, .superseded: "Something changed in the meantime, so this was not taken."
    case .approvalExpired: "The time for this ran out. Nothing was done."
    case .needsApproval, .approvalMismatch, .badSignature:
      "Your Mac did not accept the signature. Nothing was done."
    case .policyBlocked: "Your rules do not allow this."
    case .outOfBudget: "The spending limit is reached."
    case .paused: "Xinu Bot is paused."
    case .hostLocked: "This step needs your Mac unlocked."
    case .permissionMissing: "A permission is missing. This needs you at the Mac."
    case .needsSignIn: "This account needs a new sign-in."
    case .timeout: "This did not answer. Nothing was done."
    case .duplicateUnresolved: "An earlier copy may have gone. Check that first."
    case .unsupported: "Your Mac does not support this yet."
    case .daemonTooOld: "Update Xinu Bot on your Mac first. Nothing was done."
    case .notFound: "This is no longer there."
    case .diskLow: "The disk of your Mac is almost full."
    case .hostBusy: "Your Mac has other large work to do right now."
    case .ownerInControl: "Another of your devices has this computer."
    case .staleControl: "Something changed there a moment ago. Try once more."
    case .challengeLost: "This check is not there any more."
    // It was asked, and whether it did it nobody knows.
    case .houseNoAnswer: "It did not answer."
    case .houseTooLate: "Not sent: it was too late."
    case .unreachable:
      "Your Mac could not reach the new device. Bring both onto the same network and show a new code there."
    case .unknown(let why) where ViewHeld.Why.known.contains(ViewHeld.Why(rawValue: why)):
      held(ViewHeld.Why(rawValue: why))
    default: "Your Mac did not take this. Nothing was done."
    }
  }

  /// Why a tap on a view started nothing.
  public static func held(_ why: ViewHeld.Why) -> String {
    switch why {
    case .tooMany: "That was a lot of taps. Try again in an hour."
    case .atWork, .unknown: "Still at your last tap. Nothing was sent."
    }
  }

  // MARK: Card state

  /// Only the answer that can be read here can be sent again. Never replace a vault stand-in
  /// or an answer that has arrived from another device with the earlier words on this one.
  public static func heldAnswer(_ card: CardRecord, _ status: CardStatus) -> String? {
    guard case .question(let question) = card.body, card.state == .open, status.state == .open,
      question.answer == nil, question.answerRanges?.isEmpty != false,
      status.outbox == .held, status.held != nil, let words = status.heldWords,
      !words.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
    else { return nil }
    return words
  }

  /// The line under a card: what happened to it, or to the answer given here.
  static func status(_ card: CardRecord, _ status: CardStatus, thisDevice: DeviceId?) -> String? {
    if card.isSecondOpinion {
      if status.state == .expired || card.state == .expired {
        return "The time to undo this request has passed."
      }
      if status.state == .open, !status.link.isLive {
        return "Undo needs a connection to your Mac. The request may still go ahead."
      }
    }
    switch status.outbox {
    case .queued, .sending: return "Your answer is waiting to be sent"
    case .held where status.state == .open:
      if case .question = card.body {
        return heldAnswer(card, status) == nil
          ? "Your answer from before you paired again cannot be shown or resent."
          : "This answer is on hold because you paired again."
      }
      return "Your answer is from before you paired again, so it was not sent."
    case .accepted where status.state == .open: return "Answer sent"
    case .expired where status.state == .open:
      return "Your answer was not sent in time. Nothing was done."
    case .refused where status.state == .open:
      return refusal(status.refusal ?? .unknown(""))
    default: break
    }
    switch status.state {
    case .open, .unknown: return nil
    case .expired:
      // An approval already says "Request expired" above the details.
      if case .approval = card.body { return "Nothing was done." }
      return card.kind == "draft"
        // Whether one like it has gone, the card says where it is known.
        ? "This draft expired." : "This request expired and nothing was done."
    case .superseded: return "Replaced by a newer one"
    case .lost:
      return card.kind == "challenge" ? pageIsGone : "This was lost when your Mac restarted"
    case .dismissed: return who("Dismissed", card, thisDevice, status.now)
    // The picked answer is marked on the card itself.
    case .resolved
    where card.isAnswered && (card.resolvedBy == nil || card.resolvedBy == thisDevice):
      return nil
    case .resolved: return who(done(card), card, thisDevice, status.now)
    }
  }

  public static let pageIsGone = "The page with this check is gone"

  /// What became of a card that the owner answered. The card does not say what the answer was, and a refusal is one too,
  /// so nothing that was asked is ever called done.
  public static func done(_ card: CardRecord) -> String {
    switch card.body {
    case .question, .approval, .grantRenewal, .proposal, .challenge, .signIn: "Answered"
    case .draft(let draft): draft.state == .discarded ? "Discarded" : "Done"
    default: "Done"
    }
  }

  private static func who(
    _ verb: String, _ card: CardRecord, _ thisDevice: DeviceId?, _ now: Date
  ) -> String {
    guard let device = card.resolvedBy else { return verb }
    let place = device == thisDevice ? "on this \(Compat.deviceWord)" : "on another device"
    let time = card.resolvedAt.map { ", " + moment(Date(millis: $0), now: now) } ?? ""
    return "\(verb) \(place)\(time)"
  }

  /// Why an action is grey.
  static func disabled(_ effect: ActionEffect, _ status: CardStatus) -> String? {
    if effect.needsLink, !status.link.isLive { return "This needs a connection to your Mac" }
    if effect.needsApprovalKey, !status.canApprove {
      if status.isTryOut { return "In a try-out nothing is signed" }
      return "This \(Compat.deviceWord) cannot approve"
    }
    if case .answer(let body) = effect, body.action == NoticeAction.ack.rawValue,
      let why = status.noOK
    {
      return MarkedText.hasMarks(why) ? "Say this on another device" : why
    }
    return nil
  }
}

extension CardRecord {
  /// A question that shows its answer.
  fileprivate var isAnswered: Bool {
    if case .question(let question) = body { question.answer != nil } else { false }
  }
}

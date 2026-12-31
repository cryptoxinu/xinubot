import Look
import SwiftUI
import XinuCards
import XinuProtocol
import XinuVerify

/// Where a message is once the owner said "Send": it can still be stopped, it waits, or nobody knows whether it went.
enum AfterSend: Equatable {
  /// It goes at this moment by itself.
  case goes(ActionId, at: Millis)
  /// It is signed, and goes by itself once the Mac is unlocked. Until then it can be taken back.
  case waits(ActionId)
  /// A crash or a pause came between. Nothing goes until the owner says so again.
  case held(ActionId)
  case sending
  /// It is open in the app of another service, on this device or that one.
  case open(Handoff)
  /// An earlier message of the same draft of which nobody knows whether it went: from this draft's own action, or one
  /// that the owner sent by hand.
  case unsure(Settles)
  /// The owner's answer about this copy. Older cards kept only that the question was closed.
  case settled(HandoffState?)
  /// This draft's own message may have gone. `canLook`: the Mac can ask the service once more. It cannot for a message
  /// whose words were deleted meanwhile.
  case unconfirmed(ActionId, canLook: Bool)

  init?(_ draft: DraftCard, _ status: CardStatus) {
    let state = status.draft ?? draft.state
    if let settles = draft.settles {
      if let id = settles.handoffId, status.state == .resolved {
        self = .settled(draft.handoff?.id == id ? draft.handoff?.state : nil)
      } else if let action = settles.actionId, state == .sending {
        self = .unconfirmed(action, canLook: draft.actionId == action)
      } else {
        self = .unsure(settles)
      }
      return
    }
    switch state {
    case .prepared:
      guard let action = draft.actionId else { return nil }
      if draft.held == true {
        self = .held(action)
      } else if let until = draft.undoUntil {
        self =
          draft.canSend == .hostLocked
          ? .waits(action) : until > status.now.millis ? .goes(action, at: until) : .sending
      } else {
        return nil
      }
    case .handedOff:
      guard let handoff = draft.handoff else { return nil }
      self = .open(handoff)
    case .sending:
      if status.action == .unconfirmed, let action = draft.actionId {
        self = .unconfirmed(action, canLook: true)
      } else {
        self = .sending
      }
    default: return nil
    }
  }

  /// Where it goes. X answers no question about a lost send, so there the owner looks and nobody else.
  enum By: Equatable {
    case message, post
    /// To follow somebody or to like a post.
    case actOnX

    init(_ draft: DraftCard) {
      if case .x = draft.target {
        self = draft.actOnX == nil ? .post : .actOnX
      } else {
        self = .message
      }
    }
  }

  /// Each answer names what this device sees, so an answer to a send that was replaced meanwhile changes nothing.
  var actions: [CardAction] { actions(by: .message) }
  func actions(by: By) -> [CardAction] {
    switch self {
    case .goes(let action, _), .waits(let action): [Self.undo(action)]
    case .held(let action):
      [
        CardAction(
          id: "send_now", title: "Send now", style: .main,
          effect: .answer(CardAnswerBody(action: "send_now", ["actionId": .string(action)]))),
        Self.undo(action),
      ]
    case .sending, .settled: []
    case .open(let handoff): Self.byHand(handoff.id, by)
    case .unsure(let settles):
      if let handoff = settles.handoffId {
        Self.byHand(handoff, by)
      } else if let action = settles.actionId {
        Self.settle(action, by)
      } else {
        []
      }
    case .unconfirmed(let action, canLook: true) where by == .message:
      [
        CardAction(
          id: "check_again", title: "Check again", style: .main,
          effect: .answer(CardAnswerBody(action: "check_again", ["actionId": .string(action)])))
      ] + Self.settle(action, isMain: false)
    case .unconfirmed(let action, _): Self.settle(action, by)
    }
  }

  private static func undo(_ action: ActionId) -> CardAction {
    CardAction(
      id: "undo", title: "Undo",
      effect: .answer(CardAnswerBody(action: "undo", ["actionId": .string(action)])))
  }

  private static func byHand(_ id: String, _ by: By) -> [CardAction] {
    let words: (yes: LocalizedStringResource, no: LocalizedStringResource) =
      by == .actOnX ? ("I did it", "Not done") : ("I sent it", "Not sent")
    return [
      ("reported_sent", words.yes, ActionStyle.main), ("not_sent", words.no, .plain),
    ].map {
      CardAction(
        id: $0.0, title: $0.1, style: $0.2,
        effect: .answer(CardAnswerBody(action: $0.0, ["handoffId": .string(id)])))
    }
  }

  /// The owner has looked, and says what became of it.
  static func settle(
    _ action: ActionId, _ by: By = .message, isMain: Bool = true
  ) -> [CardAction] {
    let isMessage = by == .message
    let words: [(OwnerResolve.Outcome, LocalizedStringResource, ActionStyle)] = [
      (.confirmed, isMessage ? "It arrived" : "It is there", isMain ? .main : .plain),
      (.failed, isMessage ? "It did not go" : "It is not there", .plain),
    ]
    return words.map { outcome, title, style in
      CardAction(
        id: outcome.rawValue, title: title, style: style,
        effect: .sign(
          .owner(
            .resolve(
              OwnerResolve(
                expiresAt: 0, epoch: 0, deviceId: "", nonce: "", actionId: action, outcome: outcome)
            ))))
    }
  }

  // MARK: Its words

  /// Its words change with each second.
  var countdownUntil: Date? {
    if case .goes(_, let at) = self { Date(millis: at) } else { nil }
  }

  /// `place`: "on this Mac", or on the device that the owner calls so.
  func title(
    at now: Date, place: String? = nil, uncertain: Bool = false, by: By = .message
  ) -> String {
    switch self {
    case .goes(_, let at):
      let seconds = Int((Double(at - now.millis) / 1000).rounded(.up))
      return seconds > 0 ? "Goes in \(seconds) s" : "Sending"
    case .waits: return "Waits for your Mac"
    case .held: return uncertain ? "This send is on hold" : "Not sent yet"
    case .sending: return "Sending"
    case .open:
      return "Open in \(by == .message ? "Messages" : "X") \(place ?? "on another device")"
    case .unsure:
      return by == .message ? "An earlier copy may have gone" : "One like this may be on X"
    case .settled(.reported) where by != .message: return "You said it is on X"
    case .settled(.notSent) where by != .message: return "You said it is not on X"
    case .settled(.reported): return "You said you sent this message"
    case .settled(.notSent): return "You said you didn’t send this message"
    case .settled: return "Closed"
    case .unconfirmed: return by == .message ? "It may have gone" : "It may be on X"
    }
  }

  func line(thisDevice: DeviceId?, uncertain: Bool = false, by: By = .message) -> String? {
    switch self {
    case .goes, .sending, .settled: nil
    case .waits: "Your Mac is locked. It goes by itself once you unlock it."
    case .held: "Xinu Bot was stopped before it went."
    case .open(let handoff) where uncertain:
      handoff.deviceId == thisDevice ? "Did you send this copy?" : "Did you send this copy there?"
    case .open(let handoff):
      handoff.deviceId == thisDevice
        ? "Xinu Bot has not sent it. Did you?" : "Xinu Bot has not sent it. Did you send it there?"
    case .unsure where by != .message, .unconfirmed where by != .message:
      "Look at X whether it is there. Until you say so nothing like it is posted."
    case .unsure: "Look whether it arrived. Until you say so nothing goes twice."
    case .unconfirmed:
      "There was no answer in time. Your bots do not send it a second time by themselves."
    }
  }
}

/// Draw only the part that counts down. A row can stay on screen long after its deadline.
struct Countdown<Content: View>: View {
  let until: Date
  let now: () -> Date
  let content: (Date) -> Content
  @State private var ended: Date?

  var body: some View {
    if ended == until || now() >= until {
      content(max(until, now()))
    } else {
      TimelineView(.periodic(from: .now, by: 1)) { _ in
        let time = now()
        content(time).onChange(of: time >= until, initial: true) {
          if time >= until { ended = until }
        }
      }
    }
  }
}

/// It counts the seconds until it goes, and then says what is known. That can stand there for days, and no clock runs.
struct AfterSendLine: View {
  let state: AfterSend
  let by: AfterSend.By
  let stage: Stage
  let now: Date
  let uncertain: Bool
  /// Where it is open. The names of the devices are the Mac's to give.
  @State private var place: String?

  private var openOn: DeviceId? {
    if case .open(let handoff) = state { handoff.deviceId } else { nil }
  }

  var body: some View {
    Group {
      if let until = state.countdownUntil {
        Countdown(until: until, now: { max(.now, now) }) { words(at: $0) }
      } else {
        words(at: now)
      }
    }
    .accessibilityElement(children: .combine).accessibilityIdentifier("draft.after_send")
    .task(id: openOn) {
      guard let openOn else { return }
      place = await stage.place(of: openOn)
    }
  }

  private func words(at time: Date) -> some View {
    VStack(alignment: .leading, spacing: Space.hair) {
      Text(verbatim: state.title(at: time, place: place, uncertain: uncertain, by: by))
        .font(Letters.message.medium).foregroundStyle(Tint.ink).monospacedDigit()
      if let line = state.line(
        thisDevice: stage.host.thisDevice, uncertain: uncertain, by: by)
      {
        Text(verbatim: line).font(Letters.second).foregroundStyle(Tint.text2)
      }
    }
  }
}

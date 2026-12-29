import XinuProtocol

/// How a call stands for the owner, in one value that its page draws.
struct CallStand: Equatable {
  /// Who speaks for the owner's side.
  enum Speaker: Equatable {
    case bot
    /// The owner is on their way to the line, and the bot still speaks.
    case taking
    /// The owner, on this device.
    case here
    /// The owner, on another device of theirs.
    case elsewhere
    case onPhone
    /// Their telephone rings, and the bot goes on.
    case phoneRings

    var isOwner: Bool { self == .here || self == .elsewhere || self == .onPhone }
  }

  var call: CallCard
  var lines: [CallLine] = []
  var speaker = Speaker.bot
  var isLive = true
  var isLinked = true
  var canHear = true
  var isHeard = false
  var ringsPhone = false
  var isRefused = false
  /// Asked for, and not carried out yet.
  var asking: CallAct?
  var problem: String?
}

extension CallTalk {
  func stand(isLinked: Bool) -> CallStand? {
    guard let call else { return nil }
    let speaker: CallStand.Speaker =
      switch sound {
      case .speaks: .here
      case .taking: .taking
      default:
        switch call.live?.owner {
        case .on: call.live?.by == .phone ? .onPhone : .elsewhere
        case .called: .phoneRings
        default: .bot
        }
      }
    return CallStand(
      call: call, lines: lines, speaker: speaker, isLive: isLive, isLinked: isLinked,
      canHear: canHear, isHeard: sound.isOn, ringsPhone: ringsPhone, isRefused: isRefused,
      asking: asking, problem: problem)
  }
}

enum CallAct: Equatable {
  case takeOver, ring, handBack, listen, silence, hangUp, settings
  case whisper(String)
  case undo(String)
}

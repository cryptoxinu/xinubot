import Look
import XinuProtocol
import XinuStore
import XinuSync

/// What a bot does right now, for its avatar and the word beside it. The one place that decides it.
extension AvatarState {
  /// `ended` is true for the few seconds after a piece of work went well.
  init(bot: BotRecord, needsOwner: Bool, run: RunStatus?, ended: Bool, link: LinkState) {
    self =
      if bot.state != .active || link.isOutOfReach {
        .asleep
      } else if needsOwner {
        .needs
      } else if let run, run.isActive, link.isLive {
        run.state == .queued ? .heard : run.needs == nil ? .working : .waiting
      } else {
        ended ? .done : .idle
      }
  }
}

extension LinkState {
  /// The first list may be on its way over it.
  var canBring: Bool {
    switch self {
    case .live, .connecting: true
    default: false
    }
  }

  /// Nothing that a bot does could be seen from here. A connection that is only being made is not that yet.
  var isOutOfReach: Bool {
    switch self {
    case .live, .connecting, .tooOld, .clock: false
    case .noInternet, .signInPage, .unreachable, .hostSilent, .notListed, .notVerified, .daemonDown,
      .updateWaits, .noticeWaits, .paused, .revoked:
      true
    }
  }
}

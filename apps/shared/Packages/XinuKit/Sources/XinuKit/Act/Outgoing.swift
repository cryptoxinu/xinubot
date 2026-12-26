import XinuProtocol

/// What a tap on a view asks of the app. The package has no network code: the app carries these to its outbox.
public enum KitOutgoing: Sendable, Equatable {
  /// The whole view, at a part where one is named.
  case open(BlockId?)
  /// A picture of the view in full size.
  case picture(Sha256)
  /// One run of the bot. The label and the values go as data, never as the owner's words.
  case ask(KitAct)
  /// A fact of the owner's, for the lane that owns the row (L90b).
  case record(KitAct)
  /// A step that the view declared (L41).
  case step(KitAct)
  case copy(String)
  /// Take the bot's last change back.
  case undo
  /// Read the rows of this view again.
  case retry(ViewId)
}

public struct KitAct: Sendable, Equatable {
  public let view: ViewId
  public let rev: Int
  public let action: ViewActionId
  public let row: RowId?
  /// What stands in the controls, by their ids.
  public let values: JSONObject

  public init(
    view: ViewId, rev: Int, action: ViewActionId, row: RowId? = nil, values: JSONObject
  ) {
    self.view = view
    self.rev = rev
    self.action = action
    self.row = row
    self.values = values
  }
}

extension Does {
  /// What the device does by itself, without the bot.
  var onDevice: LocalOp? { local }
}

extension KitModel {
  /// Changes the view itself on the device, or hands the tap on.
  func tap(_ action: Action, row: RowId?, _ act: @MainActor @Sendable (KitOutgoing) -> Void) {
    let does = action.does
    let sent = KitAct(view: view.id, rev: view.rev, action: action.id, row: row, values: standing)
    if let local = does.onDevice {
      switch local.op {
      case .open: act(.open(local.block))
      case .copy: act(.copy(KitCopy.words(of: self, block: local.block)))
      default: apply(local)
      }
    } else if does.record != nil {
      act(.record(sent))
    } else if does.step != nil {
      act(.step(sent))
    } else if does.ask != nil {
      act(.ask(sent))
    }
  }
}

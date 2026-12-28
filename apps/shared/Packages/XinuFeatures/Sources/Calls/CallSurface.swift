import Look
import SwiftUI
import XinuCards
import XinuProtocol
import XinuSync

/// One call, while it runs and afterwards. A page of the phone; on the Mac beside the talk.
enum CallSurface: Surface {
  static let id = "call"
  static let opensAsPage = true
  static var place: SurfacePlace { .beside(width: Size.panel, least: Size.Mac.computer) }

  static func route(_ call: ActionId) -> SurfaceRoute {
    SurfaceRoute(surface: id, parameters: ["id": call])
  }

  static func open(_ call: ActionId) -> ActionEffect { .open(surface: id, ["id": call]) }

  static func screen(_ parameters: [String: String], _ context: SurfaceContext) -> some View {
    Group {
      if let workspace = context.stage.host as? Workspace, let call = parameters["id"] {
        CallScreen(id: call, workspace: workspace, stage: context.stage).id(call)
      }
    }
  }
}

/// The phone service, where the owner is reached, and what they have chosen for all calls.
enum CallsSurface: Surface {
  static let id = "calls"
  static let opensAsPage = true

  static func screen(_ parameters: [String: String], _ context: SurfaceContext) -> some View {
    Group {
      if let workspace = context.stage.host as? Workspace {
        CallsPage(CallsModel(workspace), workspace: workspace, stage: context.stage)
      }
    }
  }
}

/// "Take over" from outside the app, as from the lock screen. The page of that call takes it once, and only soon after.
@MainActor @Observable
public final class CallCommand {
  public static let shared = CallCommand()

  private(set) var wish: (call: ActionId, at: Date)?
  /// Whoever opens the app later than this finds the call as it is, and speaks when they tap.
  static let holds: TimeInterval = 30

  init() {}

  public func takeOver(_ call: ActionId, at now: Date = Date()) { wish = (call, now) }

  func take(_ call: ActionId, at now: Date = Date()) -> Bool {
    guard let wish, wish.call == call else { return false }
    self.wish = nil
    return now.timeIntervalSince(wish.at) < Self.holds
  }
}

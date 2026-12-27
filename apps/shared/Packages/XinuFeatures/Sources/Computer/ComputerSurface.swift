import Look
import SwiftUI
import XinuCards
import XinuProtocol
import XinuSync

/// One computer: `id` names it, and `at` one of its tabs. A page of the phone; on the Mac beside the talk.
enum ComputerSurface: Surface {
  static let id = Desk.computer
  static let opensAsPage = true
  static var place: SurfacePlace { .beside(width: Size.panel, least: Size.Mac.computer) }

  static func route(_ computer: ComputerId, at: LeaseId? = nil) -> SurfaceRoute {
    SurfaceRoute(surface: id, parameters: parameters(computer, at: at))
  }

  static func parameters(_ computer: ComputerId, at: LeaseId? = nil) -> [String: String] {
    var all = ["id": computer]
    all["at"] = at
    return all
  }

  static func screen(_ parameters: [String: String], _ context: SurfaceContext) -> some View {
    Group {
      if let workspace = context.stage.host as? Workspace, let computer = parameters["id"] {
        ComputerView(
          ComputerModel(computer, at: parameters["at"], host: workspace), workspace: workspace,
          stage: context.stage)
      }
    }
  }
}

/// The list of all of them.
enum ComputersSurface: Surface {
  static let id = "computers"
  static let opensAsPage = true

  static func screen(_ parameters: [String: String], _ context: SurfaceContext) -> some View {
    Group {
      if let host = context.stage.host as? any ComputerHost {
        ComputerList(host: host, stage: context.stage)
      }
    }
  }
}

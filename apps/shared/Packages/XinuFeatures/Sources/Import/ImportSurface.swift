import Foundation
import SwiftUI
import XinuCards
import XinuProtocol
import XinuSync

/// Brings over an earlier assistant (L15): the picker of the system, what was found, and one list to tick.
enum ImportSurface: Surface {
  nonisolated static let id = "import"
  static let place = SurfacePlace.middle

  /// `space`: that of the chat in which it was asked for. `into`: a bot that the owner named.
  nonisolated static func picker(space: Slug, into: Slug? = nil) -> SurfaceRoute {
    var parameters = ["space": space]
    parameters["into"] = into
    return SurfaceRoute(surface: id, parameters: parameters)
  }
  /// What was dropped on a chat needs no picker any more.
  nonisolated static func dropped(_ url: URL, space: Slug) -> SurfaceRoute {
    SurfaceRoute(
      surface: id, parameters: ["space": space, "dropped": url.path(percentEncoded: false)])
  }
  nonisolated static func list(_ importId: String, space: Slug = "") -> SurfaceRoute {
    SurfaceRoute(surface: id, parameters: ["import": importId, "space": space])
  }

  @ViewBuilder static func screen(_ parameters: [String: String], _ context: SurfaceContext)
    -> some View
  {
    if let workspace = context.stage.host as? Workspace, workspace.canImportAssistant {
      ImportPage(
        model: ImportModel(
          workspace, context.stage, space: parameters["space"] ?? "personal",
          into: parameters["into"], importId: parameters["import"]),
        stage: context.stage, dropped: parameters["dropped"].map { URL(filePath: $0) })
    }
  }

  /// The one of what was dropped that is an earlier assistant: a folder, or an archive with the files of one.
  nonisolated static func assistant(in dropped: [URL]) -> URL? {
    dropped.first {
      $0.hasDirectoryPath
        || $0.pathExtension.lowercased() == "zip" && EarlierAssistant.isIn(zip: $0)
    }
  }
}

/// "Import my old assistant" was just said: the picker comes by itself, once, where the owner said it. Later the button
/// of the card opens it.
struct OpensPicker: ViewModifier {
  let card: CardRecord
  /// Nil for every other card.
  let route: SurfaceRoute?
  let stage: Stage
  let isWanted: Bool
  @Environment(\.scenePhase) private var phase
  @MainActor private static var opened: Set<CardId> = []

  func body(content: Content) -> some View {
    content.task {
      guard let route, isWanted, phase == .active, stage.surface == nil, stage.signing == nil,
        Self.isNew(card.id, now: Date()), Self.opened.insert(card.id).inserted
      else { return }
      stage.surface = route
    }
  }

  /// The clocks of the Mac and of this device may differ a little.
  static func isNew(_ card: CardId, now: Date) -> Bool {
    PutBackWords.madeAt(card).map { abs(now.timeIntervalSince($0)) < 60 } ?? false
  }
}

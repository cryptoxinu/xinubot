import Look
import SwiftUI
import XinuCards

extension Place {
  /// It is about the owner's Mac, its devices, its accounts or this device, and a try-out has none of them (R-569).
  var isRealOnly: Bool {
    switch self {
    case .rooms, .vault, .vaultItem, .vaultAdd, .leftOver, .mac, .connection, .ownRelay, .device,
      .helper, .setUp, .waiting, .folder, .kept,
      .update, .export, .fromPhone, .nearMe, .shareBot, .addShared:
      true
    case .surface(let route): route.isRealOnly
    case .thread, .bot, .botEdit, .card, .view, .inbox, .today, .heldBack, .activity, .you,
      .mandates, .access, .rules, .rule,
      .allow, .log, .voices, .voice, .audiences, .file, .history, .suggestions, .limits, .models,
      .memory, .ways, .people, .person, .library, .newBot:
      false
    }
  }
}

extension SurfaceRoute {
  private static let realOnly: Set<String> = [
    UpdateSurface.id, OfferSurface.id, ConnectionsSurface.id, SignInsSurface.id, PutBackSurface.id,
    PlanLeaveSurface.id,
    ComputersSurface.id, ImportSurface.id, Desk.vault, Desk.computer,
    SystemsSurface.id, SystemSurface.id,
    HostedSurface.id, RecoverySurface.id, CopyBackSurface.id,
  ]
  var isRealOnly: Bool { Self.realOnly.contains(surface) }
}

extension Stage {
  /// The screen of a lane, or in a try-out the word that it has no part there. A panel is neither page nor sheet, and
  /// has its own way out.
  func screen(_ route: SurfaceRoute, isSheet: Bool = false) -> some View {
    catalog.screen(route, self).realOnly(route.isRealOnly, isSheet: isSheet)
  }
}

extension View {
  func realOnly(_ isRealOnly: Bool, isSheet: Bool = false) -> some View {
    modifier(RealOnly(isRealOnly: isRealOnly, isSheet: isSheet))
  }
}

private struct RealOnly: ViewModifier {
  let isRealOnly: Bool
  let isSheet: Bool
  @Environment(\.isTryOut) private var isTryOut

  @ViewBuilder func body(content: Content) -> some View {
    if isRealOnly, isTryOut { NotInTryOut(isSheet: isSheet) } else { content }
  }
}

/// Stands where a page of the real Xinu Bot would.
struct NotInTryOut: View {
  var isSheet = false

  var body: some View {
    SidePage("Try-out", id: "tryout.apart", isSheet: isSheet) {
      Hero(
        .app, state: .asleep, title: Text("Not in a try-out"),
        line: Text("This belongs to your real Xinu Bot. Leave the try-out to see it."))
    }
  }
}

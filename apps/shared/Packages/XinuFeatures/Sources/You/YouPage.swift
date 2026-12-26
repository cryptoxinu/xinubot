import Look
import SwiftUI
import XinuCards
import XinuCompat
import XinuSync

/// Everything that is not a bot, one card each. A lane that brings a page of its own adds its card here.
struct YouPage: View {
  let workspace: Workspace
  let roster: RosterModel
  let go: (Place) -> Void

  var body: some View {
    ScrollView {
      VStack(alignment: .leading, spacing: Space.page) {
        Text("You").titleLetters().foregroundStyle(Tint.ink).accessibilityAddTraits(.isHeader)
          .padding(.horizontal, Space.page)
        PageCards {
          PageCard("tray", "Needs you", line: needs, id: "you.needs") {
            go(.inbox)
          } mark: {
            AvatarStack(bots: roster.needing, size: Size.Avatar.sentence)
          }
          PageCard(
            "arrow.down.circle", "Update",
            line: Compat.isPhone ? "The version on your Mac" : "The version on your bots’ Mac",
            id: "you.update"
          ) { go(.update) }
          PageCard("link", "Connections", line: "What your bots may read", id: "you.connections") {
            go(.surface(SurfaceRoute(surface: ConnectionsSurface.id)))
          }
          PageCard(
            Compat.isPhone ? "display" : "network", MacPage.title, line: mac, id: "you.mac"
          ) { go(.mac) }
          PageCard(
            Compat.isPhone ? "faceid" : "touchid", "This \(Compat.deviceWord)", line: device,
            id: "you.device"
          ) { go(.device) }
        }
      }
      .padding(.top, Compat.isPhone ? Space.xxl : Size.Mac.pageTop).padding(.bottom, Space.xl)
      .pageWidth()
    }
    .accessibilityIdentifier("you")
  }

  private var needs: String {
    switch roster.needsCount {
    case 0: "Nothing waits"
    case 1: "1 thing waits"
    case let count: "\(count) things wait"
    }
  }

  private var mac: String {
    switch workspace.link {
    case .live: "Everything works."
    case .connecting: "Connecting"
    case .paused: "Paused"
    case .tooOld, .updateWaits, .clock, .notVerified, .notListed, .revoked: "Needs a look"
    case .noInternet, .signInPage, .unreachable, .hostSilent, .daemonDown: "Not connected"
    }
  }

  private var device: String {
    workspace.canApprove ? "It can approve." : "It cannot approve. Pair it again."
  }
}

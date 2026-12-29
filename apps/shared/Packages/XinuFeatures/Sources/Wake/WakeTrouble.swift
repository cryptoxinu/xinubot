import Look
import SwiftUI

/// Why this Mac does not listen for a name although the owner wants it, and what they can do.
struct WakeTrouble: View {
  let desk: WakeDesk

  var body: some View {
    if desk.isOn, let line = WakeWords.line(desk.state) {
      Text(verbatim: line).font(Letters.second).foregroundStyle(tint)
        .fixedSize(horizontal: false, vertical: true)
        .accessibilityIdentifier("wake.trouble")
      if desk.state == .stuck(.refused) {
        WordButton("Open System Settings", .ink, id: "wake.settings") { desk.openSettings() }
      }
    }
    if let lost = desk.lost {
      Text(verbatim: WakeWords.lost(lost)).font(Letters.second).foregroundStyle(Tint.ink)
        .fixedSize(horizontal: false, vertical: true).textSelection(.enabled)
        .accessibilityIdentifier("wake.lost")
    }
  }

  private var tint: Color { if case .stuck = desk.state { Tint.danger } else { Tint.text2 } }
}

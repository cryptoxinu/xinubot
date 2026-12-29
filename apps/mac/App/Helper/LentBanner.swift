import AppKit
import LentMac
import SwiftUI

/// While something of this Mac is lent, one line lies above all windows and says so (R-730, point 5).
@MainActor final class LentBanner: LentWork.Sign {
  /// Above the lower edge, where the fewest things to press lie.
  private static let gap: CGFloat = 12
  private var panel: NSPanel?

  func show(_ loan: Loan, of work: LentWork) {
    hide()
    // It takes neither the focus nor the front from the program that is being used.
    let panel = NSPanel(
      contentRect: .zero, styleMask: [.borderless, .nonactivatingPanel], backing: .buffered,
      defer: false)
    let view = NSHostingController(rootView: LentLine(work: work, loan: loan))
    view.sizingOptions = .preferredContentSize
    panel.contentViewController = view
    panel.level = .statusBar
    panel.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary, .stationary]
    panel.isMovableByWindowBackground = true
    panel.hidesOnDeactivate = false
    panel.isReleasedWhenClosed = false
    panel.backgroundColor = .clear
    panel.isOpaque = false
    panel.hasShadow = true
    if let free = NSScreen.screens.first?.visibleFrame {
      let size = view.view.fittingSize
      panel.setFrame(
        CGRect(
          x: free.midX - size.width / 2, y: free.minY + Self.gap, width: size.width,
          height: size.height), display: false)
    }
    panel.orderFrontRegardless()
    self.panel = panel
  }
  func hide() {
    panel?.close()
    panel = nil
  }
}

/// Who uses what here and for which work, and how it ends.
struct LentLine: View {
  static let width: CGFloat = 460
  let work: LentWork
  let loan: Loan

  var body: some View {
    HStack(spacing: 12) {
      Image(systemName: work.isHeld ? "hand.raised" : "cursorarrow.motionlines")
        .font(.title2).foregroundStyle(.secondary).accessibilityHidden(true)
      VStack(alignment: .leading, spacing: 2) {
        Text(work.isHeld ? LentWords.held(loan) : LentWords.uses(loan)).font(.headline)
        Text(LentWords.work(loan)).foregroundStyle(.secondary)
      }
      .lineLimit(2)
      Spacer(minLength: 0)
      if work.isHeld { Button("Let It Go On") { work.letGoOn() } }
      Button("End", role: .destructive) { work.ends() }
    }
    .padding(12)
    .frame(width: Self.width)
    .background(.regularMaterial, in: .rect(cornerRadius: 14))
    .accessibilityElement(children: .contain)
    .accessibilityLabel("This Mac is lent")
  }
}

/// In sentences. The names and the work come from the other Mac, so each stands in marks and is cut.
enum LentWords {
  static func uses(_ loan: Loan) -> String {
    let what: [String] = [
      loan.sees.map { sees in
        switch sees {
        case .program(let one): "uses “\(plain(one.name, 60))”"
        case .screen: "uses the whole screen"
        }
      },
      loan.folder.map { "runs commands in “\(plain(($0 as NSString).lastPathComponent, 60))”" },
    ].compactMap(\.self)
    return "\(plain(loan.bot, 40)) \(what.joined(separator: " and ")) on this Mac"
  }
  static func held(_ loan: Loan) -> String {
    "You are here, so \(plain(loan.bot, 40)) stands still"
  }
  static func work(_ loan: Loan) -> String { "For: \(plain(loan.work, 160))" }

  private static func plain(_ text: String, _ most: Int) -> String {
    let line = text.split(whereSeparator: { $0.isWhitespace || $0.isNewline }).joined(
      separator: " "
    )
    .filter { one in !one.unicodeScalars.contains { $0.properties.generalCategory == .format } }
    return line.count > most ? "\(line.prefix(most - 1))…" : line
  }
}

/// In the window "Help Another Mac's Bots". Both are off until the owner turns them on here.
struct LentSwitches: View {
  let desk: HelperDesk
  let lent: LentWork

  var body: some View {
    VStack(spacing: 8) {
      Toggle("Lend one program or the screen, when you ask your bot for it", isOn: binding(.desk))
      if lent.isOn[.desk] == true {
        // macOS does not tell when the owner has allowed it.
        TimelineView(.periodic(from: .now, by: 2)) { _ in
          if !lent.isAllowed {
            VStack(spacing: 8) {
              Text("macOS does not allow it yet. It needs Accessibility and Screen Recording.")
                .foregroundStyle(.secondary)
              Button("Allow in macOS…") { LentPermissions.ask() }
            }
          }
        }
      }
      Toggle("Run commands in a folder that you have named to your bot", isOn: binding(.shell))
      Text("Whoever touches this Mac stops the bot at once.").foregroundStyle(.secondary)
      if let loan = lent.loan {
        Text(LentWords.uses(loan)).font(.headline)
        Button("End", role: .destructive) { lent.ends() }
      }
    }
  }
  private func binding(_ what: LentWork.What) -> Binding<Bool> {
    Binding(
      get: { lent.isOn[what] == true }, set: { isOn in Task { await desk.sets(what, isOn) } })
  }
}

import Look
import SwiftUI
import XinuCards
import XinuCompat
import XinuProtocol
import XinuSync

/// Whether this device tells the owner of something, and how much of it others can read on its screen.
struct NoticesCard: View {
  let workspace: Workspace
  let stage: Stage
  @State private var health = Reading<HealthAnswer>()

  /// Why no notice can come to a phone, as the Mac says it. What the phone allows makes no difference then.
  static func trouble(_ health: HealthAnswer?) -> String? {
    health?.components.first { $0.component == "push.key" && !HealthLine($0).isFine }
      .map { "Your Mac cannot send notices yet: \($0.detail ?? "its push key is missing")." }
  }

  var body: some View {
    VStack(alignment: .leading, spacing: Space.m) {
      if Compat.isPhone, let trouble = Self.trouble(health.value),
        workspace.noticePermission != .refused
      {
        NoteLine(
          symbol: "exclamationmark.triangle", text: Text(verbatim: trouble), tint: Tint.danger
        )
        .accessibilityIdentifier("notices.trouble")
      }
      switch workspace.noticePermission {
      case .notAsked:
        CardHead(
          Text("Get notifications on this \(Compat.deviceWord)?"),
          line: Text(
            Compat.isPhone
              ? "When a bot needs you or is done. Only then."
              : "When a bot needs you or is done, while Xinu Bot is open. Its window may be closed."
          ))
        Pill("Turn them on", id: "notices.allow") { Task { await workspace.allowNotices() } }
      case .refused:
        CardHead(
          Text("This \(Compat.deviceWord) does not tell you anything"),
          line: Text(
            Compat.isPhone
              ? "Notices are off in the settings of your phone, under Xinu Bot."
              : "Notices are off in System Settings, under Notifications."))
      case .allowed:
        CardHead(
          Text("What a notice says"),
          line: Text(
            Compat.isPhone
              ? "Whoever holds your phone can read it while it is locked."
              : "Whoever sees the screen of this Mac can read it."))
        AnswerRow(
          Text("Only that something waits"), isPicked: !workspace.showsPreviews,
          id: "notices.generic"
        ) { show(false) }
        AnswerRow(
          Text("Which bot, and what about"), isPicked: workspace.showsPreviews,
          id: "notices.previews"
        ) { show(true) }
      }
    }
    .frame(maxWidth: .infinity, alignment: .leading)
    .padding(Space.l).ground(.card).padding(.horizontal, Space.l)
    .accessibilityElement(children: .contain).accessibilityIdentifier("notices")
    .rereads(workspace, stage, on: workspace.news.health) {
      await health.read("/health", of: workspace)
    }
  }

  private func show(_ previews: Bool) {
    do { try workspace.show(previews: previews) } catch { stage.problem = Words.problem(error) }
  }
}

/// A device that was let in since this one looked last.
struct NewDeviceCard: View {
  let device: DeviceRecord
  let workspace: Workspace
  let stage: Stage
  @State private var isBusy = false

  var body: some View {
    VStack(alignment: .leading, spacing: Space.m) {
      TileRow(
        device.kind == .phone ? "iphone" : "display",
        title: Text(MarkedText.attributed("“\(device.name)” can use Xinu Bot now")),
        line: Text(verbatim: "\(came)\(rights)"))
      Pill("This was not me", .danger, id: "newdevice.remove") {
        act { try await workspace.remove(device: device.id, stopping: true) }
      }
      .disabled(!workspace.link.isLive)
      Pill("It was me", .pale, id: "newdevice.know") { act { try workspace.know(device.id) } }
    }
    .disabled(isBusy)
    .frame(maxWidth: .infinity, alignment: .leading)
    .padding(Space.l).ground(.card).padding(.horizontal, Space.l)
    .accessibilityElement(children: .contain).accessibilityIdentifier("newdevice")
  }

  private var came: String {
    workspace.arrival(of: device.id).map { "It was added \(Words.at($0, now: workspace.now())). " }
      ?? ""
  }
  private var rights: String {
    device.canApprove ? "It may approve things too." : "It may not approve anything."
  }

  private func act(_ work: @escaping @MainActor () async throws -> Void) {
    isBusy = true
    Task {
      do { try await work() } catch { stage.problem = Words.problem(error) }
      isBusy = false
    }
  }
}

/// What the owner has to look at although no bot asks for it, one line under the header of the first page.
struct AlarmBanner: View {
  let workspace: Workspace
  let go: (Place) -> Void

  var body: some View {
    if workspace.auditNote == .changed {
      banner("The log of what was done was changed", "exclamationmark.shield", "audit", .mac)
    } else if !workspace.newDevices.isEmpty {
      banner("A new device was added", "iphone.badge.exclamationmark", "newdevice", .device)
    } else if !workspace.kept.isEmpty {
      banner("What you wrote before was not sent", "tray", "kept", .kept)
    }
  }

  private func banner(
    _ words: LocalizedStringKey, _ symbol: String, _ id: String, _ place: Place
  ) -> some View {
    Button {
      go(place)
    } label: {
      Banner(Text(words), symbol: symbol)
    }
    .buttonStyle(RowStyle())
    .accessibilityIdentifier("alarm.\(id)")
  }
}

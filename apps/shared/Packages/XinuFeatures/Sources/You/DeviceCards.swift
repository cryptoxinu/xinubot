import Look
import SwiftUI
import XinuCards
import XinuCompat
import XinuProtocol
import XinuSync

/// Whether this phone tells the owner of something, and how much of it can be read on its lock screen.
struct NoticesCard: View {
  let workspace: Workspace
  let stage: Stage

  var body: some View {
    VStack(alignment: .leading, spacing: Space.m) {
      switch workspace.noticePermission {
      case .notAsked:
        CardHead(
          Text("Shall this phone tell you?"),
          line: Text("When a bot needs you or is done. Only then."))
        Pill("Tell me here", id: "notices.allow") { Task { await workspace.allowNotices() } }
      case .refused:
        CardHead(
          Text("This phone does not tell you anything"),
          line: Text("Notices are off in the settings of your phone, under Xinu Bot."))
      case .allowed:
        CardHead(
          Text("What a notice says"),
          line: Text("Whoever holds your phone can read it while it is locked."))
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
        act { try await workspace.remove(device: device.id) }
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

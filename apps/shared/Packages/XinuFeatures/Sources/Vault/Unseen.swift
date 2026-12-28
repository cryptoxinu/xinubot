import Look
import SwiftUI
import XinuCards
import XinuCompat
import XinuProtocol
import XinuStore
import XinuSync

/// What only a removed device could see. The owner reads how many things there are, and shows them on all devices with one
/// signature. Before that nothing else is said of them (R-691).
public enum VaultUnseenSheet: Surface {
  public static let id = "vault.unseen"
  public static func screen(_ parameters: [String: String], _ context: SurfaceContext) -> some View
  {
    UnseenSheet()
  }
}

private struct UnseenSheet: View {
  @State private var isBusy = false
  @State private var problem: String?
  @Environment(VaultDesk.self) private var desk: VaultDesk?
  @Environment(\.dismiss) private var dismiss

  var body: some View {
    let unseen = desk?.content.unseen
    let mayShow = desk?.canApprove == true
    FittedSheet(id: VaultUnseenSheet.id) {
      UnseenView(
        count: desk?.content.isRead == true ? unseen?.items ?? 0 : nil, mayShow: mayShow,
        problem: problem)
    } foot: { _ in
      if let unseen, mayShow {
        UnseenView.button(unseen.items) { show(unseen) }.disabled(isBusy)
          .padding(.top, Space.page)
      }
    }
    .task { desk?.refresh() }
  }

  /// Just what the page counted. When that has changed since, the Mac refuses it and the page counts again.
  private func show(_ unseen: VaultUnseen) {
    guard let desk, !isBusy else { return }
    (isBusy, problem) = (true, nil)
    Task {
      defer { isBusy = false }
      do {
        try await desk.show(
          unseen, reason: "Show \(TurnOnView.counted(unseen.items)) on all your devices.")
        dismiss()
      } catch WorkspaceError.notSigned {} catch {
        problem = Words.problem(error)
        desk.refresh()
      }
    }
  }
}

struct UnseenView: View {
  /// Nil until the list is read.
  let count: Int?
  let mayShow: Bool
  var problem: String?

  nonisolated static func title(_ count: Int) -> String {
    count == 1
      ? "One thing can’t be seen on any device" : "\(count) things can’t be seen on any device"
  }

  static func line(_ count: Int, mayShow: Bool) -> String {
    let why =
      count == 1
      ? "It was only on a device that you removed, or its chat is gone. It is still saved."
      : "They were only on a device that you removed, or their chat is gone. They are still saved."
    guard mayShow else {
      return "\(why) Show \(count == 1 ? "it" : "them") again on a device that can approve."
    }
    return count == 1
      ? "\(why) Once you show it, all your devices can see it in the vault. The chat it came from stays private."
      : "\(why) Once you show them, all your devices can see them in the vault. The chats they came from stay private."
  }

  static func button(_ count: Int, _ show: @escaping () -> Void) -> some View {
    Pill(size: .large, id: "unseen.show", action: show) {
      PillWords(
        title: Text(verbatim: count == 1 ? "Show it on all devices" : "Show them on all devices"),
        symbol: Compat.isPhone ? "faceid" : "touchid")
    }
  }

  var body: some View {
    VStack(alignment: .leading, spacing: Space.l) {
      switch count {
      case nil: ComingRows("Your vault is on its way")
      case 0?:
        CardHead(
          Text("Nothing is hidden now"),
          line: Text("Everything in your vault can be seen on one of your devices."))
      case let count?:
        CardHead(
          Text(verbatim: Self.title(count)),
          line: Text(verbatim: Self.line(count, mayShow: mayShow)))
      }
      if let problem {
        Text(verbatim: problem).font(Letters.small).foregroundStyle(Tint.danger)
          .accessibilityIdentifier("unseen.problem")
      }
    }
  }
}

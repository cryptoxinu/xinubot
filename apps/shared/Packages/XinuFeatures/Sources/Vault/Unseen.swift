import Look
import SwiftUI
import XinuCards
import XinuCompat
import XinuProtocol
import XinuStore
import XinuSync

/// What only a removed device could see. The owner reads how many things there are, and shows them on all devices with one
/// signature. Before that nothing else is said of them (R-691). What a device left that was never the owner's comes first,
/// to be thrown away. `own`: only what was the owner's.
public enum VaultUnseenSheet: Surface {
  public static let id = "vault.unseen"
  static let own = "own"
  public static func screen(_ parameters: [String: String], _ context: SurfaceContext) -> some View
  {
    UnseenSheet(isOwn: parameters[own] != nil)
  }
}

private struct UnseenSheet: View {
  let isOwn: Bool
  @State private var isBusy = false
  @State private var throwsAway = false
  @State private var problem: String?
  @Environment(VaultDesk.self) private var desk: VaultDesk?
  @Environment(\.dismiss) private var dismiss

  var body: some View {
    let strange = isOwn ? nil : desk?.content.notYours
    let unseen = strange ?? desk?.content.unseen
    let mayShow = desk?.canApprove == true
    FittedSheet(id: VaultUnseenSheet.id) {
      UnseenView(
        count: desk?.content.isRead == true ? unseen?.items ?? 0 : nil, mayShow: mayShow,
        isStrange: strange != nil, problem: problem)
    } foot: { _ in
      if let strange {
        StrangeActs(
          count: strange.items, show: mayShow ? { show(strange) } : nil
        ) { throwsAway = true }
        .disabled(isBusy).padding(.top, Space.page)
      } else if let unseen, mayShow {
        UnseenView.button(unseen.items) { show(unseen) }.disabled(isBusy)
          .padding(.top, Space.page)
      }
    }
    .confirmationDialog(
      Text(verbatim: strange?.items == 1 ? "Throw it away?" : "Throw them away?"),
      isPresented: $throwsAway, titleVisibility: .visible, presenting: strange
    ) { strange in
      Button("Throw away", role: .destructive) { run { try await $0.throwAway(strange) } }
    } message: { _ in
      Text(
        "You can’t undo this. Older backups still hold what you throw away until newer ones have taken their place, which takes a week at least."
      )
    }
    .task { desk?.refresh() }
  }

  /// Just what the page counted. When that has changed since, the Mac refuses it and the page counts again.
  private func show(_ unseen: VaultUnseen) {
    run {
      try await $0.show(
        unseen, reason: "Show \(TurnOnView.counted(unseen.items)) on all your devices.")
    }
  }

  private func run(_ work: @escaping (VaultDesk) async throws -> Void) {
    guard let desk, !isBusy else { return }
    (isBusy, problem) = (true, nil)
    Task {
      defer { isBusy = false }
      do {
        try await work(desk)
        dismiss()
      } catch WorkspaceError.notSigned {} catch {
        problem = Words.problem(error)
        desk.refresh()
      }
    }
  }
}

/// First throwing away. Whoever wants to see it before shows it on all devices.
struct StrangeActs: View {
  let count: Int
  /// Nil on a device that cannot approve.
  let show: (() -> Void)?
  let throwAway: () -> Void

  var body: some View {
    VStack(spacing: Space.s) {
      Pill(.danger, size: .large, id: "unseen.throw_away", action: throwAway) {
        PillWords(title: Text(verbatim: count == 1 ? "Throw it away" : "Throw them away"))
      }
      if let show {
        WordButton(.ink, id: "unseen.show_first", action: show) {
          Text(verbatim: count == 1 ? "Show it on all devices" : "Show them on all devices")
        }
        .frame(minHeight: Size.touch)
      }
    }
  }
}

struct UnseenView: View {
  /// Nil until the list is read.
  let count: Int?
  let mayShow: Bool
  /// They came from a device that the owner said was not theirs.
  var isStrange = false
  var problem: String?

  nonisolated static func title(_ count: Int, isStrange: Bool = false) -> String {
    guard !isStrange else {
      return "\(count == 1 ? "One thing" : "\(count) things") came from a device that wasn’t yours"
    }
    return count == 1
      ? "One thing can’t be seen on any device" : "\(count) things can’t be seen on any device"
  }

  static func strangeLine(_ count: Int, mayShow: Bool) -> String {
    let (it, them) = count == 1 ? ("It is", "it") : ("They are", "them")
    let first =
      mayShow
      ? "If you want to look first, show \(them) on all your devices."
      : "If you want to look first, show \(them) on a device that can approve."
    return
      "\(it) in your vault, but none of your devices shows \(them). If you don’t need \(them), throw \(them) away. \(first)"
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
          Text(verbatim: Self.title(count, isStrange: isStrange)),
          line: Text(
            verbatim: isStrange
              ? Self.strangeLine(count, mayShow: mayShow) : Self.line(count, mayShow: mayShow)))
      }
      if let problem {
        Text(verbatim: problem).font(Letters.small).foregroundStyle(Tint.danger)
          .accessibilityIdentifier("unseen.problem")
      }
    }
  }
}

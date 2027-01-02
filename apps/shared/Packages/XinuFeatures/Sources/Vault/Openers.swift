import Look
import SwiftUI
import XinuCards
import XinuCompat
import XinuProtocol
import XinuStore
import XinuSync

/// Who can open the vault: the page for a new device, a lost one and the vault's key (R-314). `device`: the one that is
/// lost, when something said so.
public enum VaultOpeners: Surface {
  public static let id = "vault.openers"
  public static func screen(_ parameters: [String: String], _ context: SurfaceContext) -> some View
  {
    OpenersSheet(lost: parameters["device"])
  }
}

/// One line of the page: a device or the recovery key.
struct Opener: Equatable, Identifiable {
  enum Act: Equatable { case letIn, letPaperIn }

  let id: String
  let symbol: String
  let name: String
  let line: String
  var act: Act?
  /// A device that can be removed here.
  var isOther = false
  var isGone = false

  static func all(
    _ devices: [DeviceRecord], _ content: VaultContent, own: DeviceId?, now: Date
  ) -> [Opener] {
    let here = devices.filter { device in
      device.state == .enrolled
        && (device.canApprove || device.opensVault == true || device.id == own)
    }
    var all = here.map { device in
      let asks = content.asks.contains(device.id)
      let state =
        device.opensVault == true
        ? "Opens the vault" : asks ? "Asks to be let in" : "Doesn’t open the vault"
      return Opener(
        id: device.id, symbol: symbol(device), name: device.name,
        line: device.id == own ? "This \(Compat.deviceWord). \(state)." : state,
        act: asks && content.opens && device.id != own ? .letIn : nil, isOther: device.id != own)
    }
    let words: String =
      switch content.paper {
      case .ready: "Opens the vault too"
      case .waits: "Doesn’t open the vault yet"
      default: "There is none yet. Xinu Host on your Mac makes one."
      }
    all.append(
      Opener(
        id: VaultDesk.paperName, symbol: "key.horizontal", name: "Your recovery key", line: words,
        act: content.paper == .waits && content.opens ? .letPaperIn : nil))
    return all
      + devices.filter { $0.state == .revoked && $0.openedVault == true }.map { device in
        let when = device.revokedAt.map { " \(VaultWords.when($0, now: now))" } ?? ""
        return Opener(
          id: device.id, symbol: symbol(device), name: device.name,
          line: "Removed\(when). It still has the key of your vault.", isGone: true)
      }
  }

  private static func symbol(_ device: DeviceRecord) -> String {
    device.kind == .phone ? "iphone" : "desktopcomputer"
  }
}

private struct OpenersSheet: View {
  let lost: DeviceId?
  @State private var isBusy = false
  @State private var problem: String?
  @State private var removing: Opener?
  /// So many things can be seen on that device alone. Nil: it is not known.
  @State private var onlyThere: Int?
  @State private var isStartingOver = false
  @Environment(VaultDesk.self) private var desk: VaultDesk?

  var body: some View {
    FittedSheet(id: VaultOpeners.id) {
      if let desk {
        OpenersView(
          openers: Opener.all(desk.devices, desk.content, own: desk.ownDevice, now: desk.now),
          lost: lost, opens: desk.content.opens, isClosed: desk.content.isClosed,
          mayBegin: desk.mayBegin, problem: problem, act: act, remove: ask)
      }
    } foot: { _ in
      foot.disabled(isBusy).padding(.top, Space.page)
    }
    .task { try? await desk?.readDevices() }
    .confirmationDialog(
      Text(verbatim: "Remove \(removing?.name ?? "it")?"), isPresented: isRemoving,
      titleVisibility: .visible, presenting: removing
    ) { opener in
      Button("Remove", role: .destructive) { lose(opener) }
      if onlyThere == nil { Button("Look again") { ask(opener) } }
    } message: { _ in
      Text(verbatim: OpenersView.removal(opens: desk?.content.opens == true, onlyThere: onlyThere))
    }
    .confirmationDialog(
      "Start again with a new key?", isPresented: $isStartingOver, titleVisibility: .visible
    ) {
      Button("Start again", role: .destructive) {
        run { try await $0.startOver(reason: "Start the vault again with a new key") }
      }
    } message: {
      Text("What is in the vault now stays closed for good. You can add it again.")
    }
  }

  private var isRemoving: Binding<Bool> {
    Binding(get: { removing != nil }, set: { if !$0 { removing = nil } })
  }

  @ViewBuilder private var foot: some View {
    let lostOne = desk?.devices.first { $0.id == lost && $0.state == .enrolled }
    if let lostOne, lostOne.id != desk?.ownDevice {
      Pill("Remove it", size: .large, id: "openers.remove") {
        ask(Opener(id: lostOne.id, symbol: "", name: lostOne.name, line: ""))
      }
    } else if desk?.content.opens == true {
      Pill(
        "Change the vault’s key", symbol: Compat.isPhone ? "faceid" : "touchid", size: .large,
        id: "openers.change"
      ) { run { try await $0.changeKey(reason: "Give your vault a new key") } }
    } else if desk?.content.isClosed == true, desk?.mayBegin == true {
      Pill("Start again", size: .large, id: "openers.start_over") { isStartingOver = true }
    }
  }

  private func act(_ opener: Opener) {
    run { desk in
      switch opener.act {
      case .letIn: try await desk.letIn(opener.id, reason: "Let \(opener.name) open your vault")
      case .letPaperIn: try await desk.letPaperIn(reason: "Let your recovery key open your vault")
      case nil: break
      }
    }
  }

  /// Asks before it goes, with what nobody could see after that. Without that number the question comes all the same.
  private func ask(_ opener: Opener) {
    guard let desk, !isBusy else { return }
    isBusy = true
    Task {
      onlyThere = await desk.seenOnly(on: opener.id)
      isBusy = false
      removing = opener
    }
  }

  private func lose(_ opener: Opener) {
    run { desk in
      try await desk.lose(opener.id, reason: "Give your vault a key that \(opener.name) never had")
    }
  }

  private func run(_ work: @escaping (VaultDesk) async throws -> Void) {
    guard let desk, !isBusy else { return }
    (isBusy, problem) = (true, nil)
    Task {
      defer { isBusy = false }
      do { try await work(desk) } catch WorkspaceError.notSigned {} catch {
        problem = Words.problem(error)
      }
    }
  }
}

/// The page without its buttons at the foot.
struct OpenersView: View {
  let openers: [Opener]
  var lost: DeviceId?
  let opens: Bool
  var isClosed = false
  /// Whether this build may give the vault a new beginning.
  var mayBegin = true
  var problem: String?
  let act: (Opener) -> Void
  let remove: (Opener) -> Void

  static func removal(opens: Bool, onlyThere: Int? = 0) -> String {
    let ends = removal(opens)
    guard let onlyThere else { return "\(ends) \(VaultWords.notCounted(on: "that device"))" }
    guard onlyThere > 0 else { return ends }
    return "\(ends) \(VaultWords.onlyThere(onlyThere)). \(VaultWords.afterRemoval(onlyThere))"
  }
  private static func removal(_ opens: Bool) -> String {
    opens
      ? "It stops working with Xinu Bot at once. Then your vault gets a new key that it never had, with one \(Compat.isPhone ? "Face ID" : "Touch ID")."
      : "It stops working with Xinu Bot at once."
  }

  var body: some View {
    VStack(alignment: .leading, spacing: Space.l) {
      let named = openers.first { $0.id == lost && $0.isOther }
      CardHead(
        named.map { Text(verbatim: "Is \($0.name) lost?") } ?? Text("Who can open your vault"),
        line: Text(verbatim: named == nil ? line : Self.removal(opens: opens)))
      if let problem {
        Text(verbatim: problem).font(Letters.small).foregroundStyle(Tint.danger)
          .accessibilityIdentifier("openers.problem")
      }
      VStack(alignment: .leading, spacing: Space.l) {
        ForEach(openers.filter { !$0.isGone }) { row($0) }
      }
      let gone = openers.filter(\.isGone)
      if !gone.isEmpty {
        VStack(alignment: .leading, spacing: Space.l) {
          Hairline()
          ForEach(gone) { row($0) }
          NoteLine(
            symbol: "exclamationmark.triangle",
            text: Text("Could somebody else have it? Then change the vault’s key."),
            tint: Tint.danger)
        }
      }
      if opens {
        Text(
          "A new key locks everything again. Whoever opens your vault now keeps opening it, and a removed device doesn’t."
        )
        .font(Letters.small).foregroundStyle(Tint.text2)
      }
    }
  }

  private var line: String {
    if opens {
      return "Each device needs your face or finger. Your Mac alone opens only what is on “Always”."
    }
    guard !isClosed else {
      return "No device and no recovery key opens it any more. What is in it stays closed."
        + (mayBegin ? "" : " This version of Xinu Bot can’t start it again yet.")
    }
    return "This \(Compat.deviceWord) can’t yet. Let it in on a device that opens the vault."
  }

  private func row(_ opener: Opener) -> some View {
    ViewThatFits(in: .horizontal) {
      HStack(alignment: .center, spacing: Space.m) {
        words(opener)
        end(opener)
      }
      VStack(alignment: .leading, spacing: Space.s) {
        words(opener)
        end(opener)
      }
    }
    .accessibilityElement(children: .contain).accessibilityIdentifier("openers.\(opener.id)")
  }

  private func words(_ opener: Opener) -> some View {
    TileRow(
      opener.symbol, title: Text(verbatim: opener.name).exactly(), line: Text(verbatim: opener.line)
    )
    .frame(minWidth: Size.emptyLift)
  }

  @ViewBuilder private func end(_ opener: Opener) -> some View {
    if opener.act != nil {
      Pill("Let in", .pale, size: .small, id: "openers.let_in.\(opener.id)") { act(opener) }
    }
    if opener.isOther {
      Menu {
        Button("I lost it", systemImage: "minus.circle", role: .destructive) { remove(opener) }
      } label: {
        Image(systemName: "ellipsis").foregroundStyle(Tint.text2)
          .frame(width: Size.touch, height: Size.touch).contentShape(.rect)
      }
      .buttonStyle(.plain).accessibilityLabel("More for \(opener.name)")
      .accessibilityIdentifier("openers.more.\(opener.id)")
    }
  }
}

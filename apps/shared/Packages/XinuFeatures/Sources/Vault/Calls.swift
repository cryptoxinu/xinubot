import Look
import SwiftUI
import XinuCards
import XinuCompat
import XinuProtocol
import XinuStore
import XinuSync

/// What the vault wants of the owner, over its list. Each is one card, and there is none on most days.
enum VaultCall: Equatable, Identifiable {
  /// Another device asks to be let in.
  case asks(DeviceId, name: String)
  /// This device opens nothing. What can let it in: another device, the recovery key, or neither.
  case waits(byDevice: Bool, byPaper: Bool)
  /// Nothing opens the vault any more.
  case closed
  /// So many can’t be seen on any device any more.
  case unseen(Int)
  /// So many came from a device that was never the owner's.
  case notYours(Int)
  /// So many were on "Always".
  case turnOn(Int, Why)
  /// The recovery key is there and opens nothing yet.
  case paper
  /// What was removed last is still in older backups.
  case removed(String, VaultInBackups)

  /// Why bots ask for something that was on "Always".
  enum Why: Equatable {
    case restore, newValue, both, deviceGone, several

    init(_ items: [ItemId], renewed: Set<ItemId>, deviceGone: Set<ItemId> = []) {
      let new = items.count { renewed.contains($0) }
      let gone = items.count { deviceGone.contains($0) }
      self =
        gone > 0
        ? (gone == items.count ? .deviceGone : .several)
        : new == 0 ? .restore : new == items.count ? .newValue : .both
    }

    func line(_ count: Int) -> String {
      switch self {
      case .restore: "Your Mac was restored, so bots ask you each time now."
      case .newValue where count == 1: "It has a new value, so bots ask you each time now."
      case .newValue: "They have new values, so bots ask you each time now."
      case .both:
        "Your Mac was restored, and some have a new value, so bots ask you each time now."
      case .deviceGone:
        "The device you approved \(count == 1 ? "it" : "them") on was removed or set up again, so bots ask you each time now."
      case .several:
        "Something changed since you approved them, so bots ask you each time now."
      }
    }
  }

  var id: String {
    switch self {
    case .asks(let device, _): "asks.\(device)"
    case .waits: "waits"
    case .closed: "closed"
    case .unseen: "unseen"
    case .notYours: "not_yours"
    case .turnOn: "turn_on"
    case .paper: "paper"
    case .removed: "removed"
    }
  }

  static func all(
    _ content: VaultContent, _ devices: [DeviceRecord], canApprove: Bool,
    removed: StillInBackups? = nil
  ) -> [VaultCall] {
    let last = removed.map { VaultCall.removed($0.title, $0.backups) }
    // Also before the set-up, and on a device that opens nothing: those things are saved all the same.
    let hidden =
      content.isRead
      ? [
        content.notYours.map { VaultCall.notYours($0.items) },
        content.unseen.map { VaultCall.unseen($0.items) },
      ] : []
    return ([last] + hidden).compactMap { $0 } + waiting(content, devices, canApprove)
  }

  private static func waiting(
    _ content: VaultContent, _ devices: [DeviceRecord], _ canApprove: Bool
  ) -> [VaultCall] {
    guard content.isRead, content.isSetUp else { return [] }
    guard content.opens else {
      if content.isClosed { return canApprove ? [.closed] : [] }
      let byDevice = devices.contains { $0.opensVault == true }
      return canApprove
        ? [.waits(byDevice: byDevice, byPaper: content.paper == .ready)] : []
    }
    let asks = content.asks.map { id in
      VaultCall.asks(id, name: devices.first { $0.id == id }?.name ?? "A device")
    }
    let off = content.wereAlways
    return asks
      + (off.isEmpty
        ? []
        : [.turnOn(off.count, Why(off, renewed: content.renewed, deviceGone: content.deviceGone))])
      + (content.paper == .waits ? [.paper] : [])
  }

  var words: (title: String, line: String, button: LocalizedStringKey, symbol: String) {
    switch self {
    case .asks(_, let name):
      (
        "\(name) asks to open your vault",
        "It was paired with your Mac. Let it in if it is yours.", "Look at it",
        "key.horizontal"
      )
    case .waits(let byDevice, let byPaper):
      (
        "This \(Compat.deviceWord) can’t open the vault yet",
        Self.help(byDevice, byPaper), "See how", "lock"
      )
    case .closed:
      (
        "Nothing opens your vault any more",
        "Every device and recovery key that could is gone. What is in it stays closed.",
        "See what helps",
        "lock"
      )
    case .unseen(let count):
      (
        UnseenView.title(count),
        count == 1
          ? "It is still saved. You can show it on all of them."
          : "They are still saved. You can show them on all of them.", "Review", "eye.slash"
      )
    case .notYours(let count):
      (
        UnseenView.title(count, isStrange: true),
        "None of your devices shows \(count == 1 ? "it" : "them"). You can throw \(count == 1 ? "it" : "them") away.",
        "Review", "eye.slash"
      )
    case .turnOn(let count, let why):
      (
        "\(TurnOnView.counted(count)) \(count == 1 ? "asks" : "ask") you each time again",
        why.line(count),
        "Look at \(count == 1 ? "it" : "them")",
        "arrow.uturn.backward"
      )
    case .paper:
      (
        "Your recovery key can’t open the vault yet",
        "Enable it now so you can open the vault if you lose all your devices.",
        "See how",
        "key.horizontal"
      )
    case .removed(let title, let backups):
      ("“\(title)” is removed", Self.held(by: backups), "Got it", "trash")
    }
  }

  /// Only what is certain: a backup goes once a newer one was read back, and nobody knows when a disk is there again.
  private static func held(by backups: VaultInBackups) -> String {
    let day = { (at: Millis) in
      Date(millis: at).formatted(.dateTime.weekday(.wide).day().month(.wide))
    }
    let last = day(backups.sets.max() ?? backups.goBy)
    let isOne = backups.sets.count == 1
    let holds =
      isOne
      ? "The backup from \(last) still holds it."
      : "\(backups.sets.count) backups, up to the one from \(last), still hold it."
    let goes =
      "\(isOne ? "It goes" : "They go") once a newer backup is made and checked, not before \(day(backups.goBy))."
    guard backups.isAway == true else { return "\(holds) \(goes)" }
    return
      "\(holds) \(goes) Your backup disk is away. Until it is connected, \(isOne ? "it stays" : "they stay")."
  }

  private static func help(_ byDevice: Bool, _ byPaper: Bool) -> String {
    switch (byDevice, byPaper) {
    case (true, true):
      "Let it in on another of your devices, or type your recovery key at your Mac."
    case (true, false): "Approve it on another device that can open your vault."
    case (false, true): "Type your recovery key at your Mac to let it in."
    case (false, false):
      "Let it in on a device that opens the vault."
    }
  }

  /// Where it is settled; nil: it is only read.
  var route: SurfaceRoute? {
    switch self {
    case .asks, .waits, .closed, .paper: SurfaceRoute(surface: VaultOpeners.id)
    case .notYours: SurfaceRoute(surface: VaultUnseenSheet.id)
    case .unseen:
      SurfaceRoute(surface: VaultUnseenSheet.id, parameters: [VaultUnseenSheet.own: "true"])
    case .turnOn: SurfaceRoute(surface: VaultTurnOn.id)
    case .removed: nil
    }
  }
}

struct VaultCalls: View {
  let calls: [VaultCall]
  let read: () -> Void
  let open: (SurfaceRoute) -> Void

  /// The one black pill of the page belongs to the first that leads somewhere.
  static func main(of calls: [VaultCall]) -> String? { calls.first { $0.route != nil }?.id }

  var body: some View {
    VStack(spacing: Space.ten) {
      ForEach(calls) { call in
        let words = call.words
        VStack(alignment: .leading, spacing: Space.card) {
          TileRow(
            words.symbol, title: Text(verbatim: words.title).exactly(),
            line: Text(verbatim: words.line))
          Pill(
            words.button, call.id == Self.main(of: calls) ? .main : .pale,
            id: "vault.call.\(call.id)"
          ) {
            if let route = call.route { open(route) } else { read() }
          }
          .frame(maxWidth: .infinity, alignment: .trailing)
        }
        .padding(Space.l).ground(.card)
        .accessibilityElement(children: .contain).accessibilityIdentifier("vault.calls.\(call.id)")
      }
    }
    .padding(.horizontal, Space.l)
  }
}

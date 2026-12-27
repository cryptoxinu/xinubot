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
  /// So many were on "Always" before a restore.
  case turnOn(Int)
  /// The recovery key is there and opens nothing yet.
  case paper
  /// What was removed last is still in older backups.
  case removed(String, backups: Int, goBy: Date)

  var id: String {
    switch self {
    case .asks(let device, _): "asks.\(device)"
    case .waits: "waits"
    case .turnOn: "turn_on"
    case .paper: "paper"
    case .removed: "removed"
    }
  }

  static func all(
    _ content: VaultContent, _ devices: [DeviceRecord], canApprove: Bool,
    removed: StillInBackups? = nil
  ) -> [VaultCall] {
    let last = removed.map { gone in
      VaultCall.removed(
        gone.title, backups: gone.backups.sets.count, goBy: Date(millis: gone.backups.goBy))
    }
    return (last.map { [$0] } ?? []) + waiting(content, devices, canApprove)
  }

  private static func waiting(
    _ content: VaultContent, _ devices: [DeviceRecord], _ canApprove: Bool
  ) -> [VaultCall] {
    guard content.isRead, content.isSetUp else { return [] }
    guard content.opens else {
      let byDevice = devices.contains { $0.opensVault == true }
      return canApprove
        ? [.waits(byDevice: byDevice, byPaper: content.paper == .ready)] : []
    }
    let asks = content.asks.map { id in
      VaultCall.asks(id, name: devices.first { $0.id == id }?.name ?? "A device")
    }
    return asks + (content.wereAlways.isEmpty ? [] : [.turnOn(content.wereAlways.count)])
      + (content.paper == .waits ? [.paper] : [])
  }

  var words: (title: String, line: String, button: LocalizedStringKey, symbol: String) {
    switch self {
    case .asks(_, let name):
      (
        "\(name) asks to open your vault",
        "It was paired with your Mac. Let it in if it is yours.", "Look", "key.horizontal"
      )
    case .waits(let byDevice, let byPaper):
      (
        "This \(Compat.deviceWord) can’t open the vault yet",
        Self.help(byDevice, byPaper), "Look", "lock"
      )
    case .turnOn(let count):
      (
        "\(TurnOnView.counted(count)) had “Always”",
        "Your Mac was restored, so bots ask you each time now.", "Turn on again",
        "arrow.uturn.backward"
      )
    case .paper:
      (
        "Your recovery key can’t open the vault yet",
        "Without it, losing your devices would close the vault for good.", "Let it in",
        "key.horizontal"
      )
    case .removed(let title, let count, let goBy):
      (
        "“\(title)” is removed", Self.held(by: count, until: goBy), "OK", "trash"
      )
    }
  }

  private static func held(by count: Int, until goBy: Date) -> String {
    let day = goBy.formatted(.dateTime.weekday(.wide).day().month(.wide))
    return count == 1
      ? "One older backup still holds it. It goes by \(day)."
      : "\(count) older backups still hold it. They go by \(day)."
  }

  private static func help(_ byDevice: Bool, _ byPaper: Bool) -> String {
    switch (byDevice, byPaper) {
    case (true, true):
      "Let it in on another of your devices, or type your recovery key at your Mac."
    case (true, false): "Let it in on another of your devices."
    case (false, true): "Type your recovery key at your Mac to let it in."
    case (false, false): "No other device and no recovery key opens it."
    }
  }

  /// Where it is settled; nil: it is only read.
  var route: SurfaceRoute? {
    switch self {
    case .asks, .waits, .paper: SurfaceRoute(surface: VaultOpeners.id)
    case .turnOn: SurfaceRoute(surface: VaultTurnOn.id)
    case .removed: nil
    }
  }
}

struct VaultCalls: View {
  let calls: [VaultCall]
  let read: () -> Void
  let open: (SurfaceRoute) -> Void

  var body: some View {
    VStack(spacing: Space.ten) {
      ForEach(calls) { call in
        let words = call.words
        VStack(alignment: .leading, spacing: Space.card) {
          TileRow(
            words.symbol, title: Text(verbatim: words.title).exactly(),
            line: Text(verbatim: words.line))
          Pill(words.button, id: "vault.call.\(call.id)") {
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

import Look
import Observation
import SwiftUI
import XinuCards
import XinuCompat
import XinuProtocol
import XinuSync

/// An approval that this device cannot sign: which of the owner's other devices can, and when a notice went there.
@MainActor @Observable
final class HandOver {
  /// Nil until they were read.
  private(set) var devices: [DeviceRecord]?
  private(set) var problem: String?
  private(set) var isSending = false
  private(set) var isResting: Bool
  let card: CardId
  @ObservationIgnored private let workspace: Workspace

  init(_ card: CardId, workspace: Workspace) {
    self.card = card
    self.workspace = workspace
    isResting = workspace.notified[card]?.rests(at: workspace.now()) == true
  }

  var canSend: Bool {
    devices?.isEmpty == false && !isSending && !isResting && workspace.link.isLive
  }

  func load() async {
    do {
      devices = try await workspace.approvers()
      problem = nil
    } catch is CancellationError {} catch { problem = Words.problem(error) }
  }

  func send() async {
    guard canSend else { return }
    isSending = true
    defer { isSending = false }
    do {
      try await workspace.notify(card: card)
      problem = nil
      isResting = true
    } catch is CancellationError {} catch { problem = Words.problem(error) }
  }

  /// Ends when the next notice may go.
  func rest() async {
    guard let last = workspace.notified[card] else { return }
    let left = CardNotice.rest - workspace.now().timeIntervalSince(last.asked)
    if left > 0 { try? await Task.sleep(for: .seconds(left)) }
    if !Task.isCancelled { isResting = false }
  }

  /// A closed lid is soon opened, and a word of the owner is soon said, so that comes first.
  var why: LocalizedStringResource {
    switch workspace.approving {
    case .resting, .inQuestion: workspace.approving.line
    default: "This \(Compat.deviceWord) cannot approve."
    }
  }

  func line(_ device: DeviceRecord) -> String {
    guard let last = workspace.notified[card] else { return "Can approve" }
    guard let time = last.sent[device.id] else { return "No notice went there" }
    return "Notice went \(Words.at(time, now: workspace.now()))"
  }
}

/// "Approve on", below what is asked.
struct ApproveOn: View {
  let model: HandOver
  let isLive: Bool

  var body: some View {
    VStack(alignment: .leading, spacing: Space.m) {
      if let devices = model.devices, devices.isEmpty {
        SheetHeading("This \(Compat.deviceWord) cannot approve, and no other device can")
        Text("Pair one with a face or a finger that it knows. You can still say no here.")
          .font(Letters.second).foregroundStyle(Tint.text2)
          .fixedSize(horizontal: false, vertical: true)
      } else {
        SheetHeading("Approve on")
        ForEach(model.devices ?? [], id: \.id) { row($0) }
        Text("\(model.why) You can still say no here.")
          .font(Letters.second).foregroundStyle(Tint.text2)
          .fixedSize(horizontal: false, vertical: true)
      }
      if let problem = model.problem {
        Text(problem).font(Letters.small).foregroundStyle(Tint.danger)
          .fixedSize(horizontal: false, vertical: true)
          .accessibilityIdentifier("handover.problem")
      }
    }
    .accessibilityElement(children: .contain).accessibilityIdentifier("handover")
    .task(id: isLive) { if isLive { await model.load() } }
    .task(id: model.isResting) { await model.rest() }
  }

  private func row(_ device: DeviceRecord) -> some View {
    HStack(spacing: Space.m) {
      Tile(OtherDevices.symbol(device.kind), isSmall: true)
      VStack(alignment: .leading, spacing: 0) {
        Text(MarkedText.attributed(device.name)).exactly().font(Letters.message.medium)
        Text(verbatim: model.line(device)).font(Letters.second).foregroundStyle(Tint.text2)
      }
      .fixedSize(horizontal: false, vertical: true)
    }
    .accessibilityElement(children: .combine).accessibilityIdentifier("handover.device")
  }
}

/// It stands where the pill to sign stands otherwise.
struct SendAgainPill: View {
  let model: HandOver

  var body: some View {
    if model.devices?.isEmpty != true {
      Pill(size: .large, id: "signing.notify") {
        Task { await model.send() }
      } words: {
        Text(model.isResting ? "Notice sent" : "Send again")
      }
      .disabled(!model.canSend)
    }
  }
}

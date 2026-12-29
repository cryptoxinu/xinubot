import Foundation
import Look
import SwiftUI
import XinuCards
import XinuProtocol
import XinuStore
import XinuSync

/// Only the Mac supplies a folder panel. The resulting rule follows the same sheet as other settings.
public struct MacFileChoices: Sendable {
  public let selection: @MainActor @Sendable (DeviceId) async throws -> String?
  public let change: @MainActor @Sendable (DeviceId, Bool) async throws -> JSONValue?
  public init(
    selection: @escaping @MainActor @Sendable (DeviceId) async throws -> String?,
    change: @escaping @MainActor @Sendable (DeviceId, Bool) async throws -> JSONValue?
  ) {
    self.selection = selection
    self.change = change
  }
}

extension EnvironmentValues {
  @Entry public var macFileChoices: MacFileChoices?
  @Entry var fileStage: Stage?
}

struct MacFileSwitch: View {
  var offer: DeviceId?
  @Environment(\.macFileChoices) private var choices
  @Environment(\.fileStage) private var stage
  @State private var enabled = false
  @State private var busy = false
  @State private var note: String?

  var body: some View {
    if let choices, let stage, let device = stage.host.thisDevice, offer == nil || offer == device {
      VStack(alignment: .leading, spacing: Space.s) {
        if offer == nil {
          Toggle(
            "Let my bots look here",
            isOn: Binding(get: { enabled }, set: { turn($0, choices, stage, device) })
          )
          .toggleStyle(.switch).accessibilityIdentifier("mac.find")
          Text("Find files in folders you choose. Only a file you pick is copied.").font(
            Letters.small)
        } else if !enabled {
          WordButton("Let my bots look here", .ink, id: "mac.find.offer") {
            turn(true, choices, stage, device)
          }
        }
        if let note { Text(verbatim: note).font(Letters.small) }
      }.disabled(busy).task(id: device) {
        do { try await refresh(choices, stage, device) } catch {
          note = "Open this Mac’s settings again to check your folders."
        }
      }
    }
  }

  private func refresh(_ choices: MacFileChoices, _ stage: Stage, _ device: DeviceId) async throws {
    guard let selected = try await choices.selection(device) else {
      enabled = false
      return
    }
    let data = try await stage.host.read("/policy")
    let policy = try JSONDecoder().decode(PolicyNow.self, from: data)
    enabled = policy.items.contains { item in
      guard item.kind == "thing_setting", item.key == "mac-folders:" + device,
        item.counts != false, case .object(let value) = item.value
      else { return false }
      return value["selection"] == .string(selected)
    }
    note = enabled ? nil : "Access is off until you sign the folder change."
  }

  private func turn(_ on: Bool, _ choices: MacFileChoices, _ stage: Stage, _ device: DeviceId) {
    guard !busy else { return }
    busy = true
    note = nil
    Task {
      defer { busy = false }
      do {
        guard let value = try await choices.change(device, on) else { return }
        enabled = false
        let item = JSONValue.object([
          "kind": .string("thing_setting"), "key": .string("mac-folders:" + device), "value": value,
        ])
        let pending = try await stage.host.now(
          Mutation(kind: .other, route: "POST /policy/pending", body: ["items": .array([item])])
        ).read(PolicyPendingAnswer.self)
        if pending.inForce == true {
          if on { try await refresh(choices, stage, device) }
          return
        }
        note = "Folder access starts once you sign the change."
        guard stage.host.canApprove else {
          note = "Sign the folder change on your phone."
          return
        }
        await stage.perform(
          .sign(
            .owner(
              .policy(
                OwnerPolicy(
                  expiresAt: 0, epoch: 0, deviceId: "", nonce: "", pendingId: pending.pendingId,
                  diffDigest: pending.diffDigest, policyVersion: pending.policyVersion,
                  automations: pending.automations)))), card: nil)
        try await refresh(choices, stage, device)
      } catch {
        note =
          on
          ? "Choose your folders again when this Mac is connected."
          : "Check the connection and turn off access again."
      }
    }
  }
}

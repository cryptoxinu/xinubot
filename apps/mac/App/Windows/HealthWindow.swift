import HelperCore
import SwiftUI
import XinuProtocol

struct HealthWindow: View {
  let model: HostModel
  @State private var devices: [DeviceRecord] = []
  @State private var revoking: DeviceRecord?
  @State private var membership = Date()
  @State private var isChecking = false

  private func rows(_ weights: HealthRow.Weight...) -> [HealthRow] {
    weights.flatMap { weight in model.rows.filter { $0.weight == weight } }
  }

  var body: some View {
    Form {
      Section("Needs You") {
        let trouble = rows(.critical, .fault)
        if trouble.isEmpty { Label("Nothing right now.", systemImage: "checkmark.circle") }
        ForEach(trouble) { HealthLine(row: $0) }
      }
      if !rows(.notice).isEmpty {
        Section("Good to Know") { ForEach(rows(.notice)) { HealthLine(row: $0) } }
      }
      if !rows(.fine).isEmpty {
        Section("Working") { ForEach(rows(.fine)) { HealthLine(row: $0) } }
      }
      Section("Paired Devices") {
        if devices.isEmpty { Text("None, or Xinu Bot is not running.").foregroundStyle(.secondary) }
        ForEach(devices, id: \.id) { device in
          LabeledContent {
            Button("Revoke…", role: .destructive) { revoking = device }
          } label: {
            Text(shownName(device.name))
            Text(device.canApprove ? "May approve" : "Cannot approve")
          }
        }
      }
      Section("Developer Membership") {
        DatePicker("Ends on", selection: $membership, displayedComponents: .date)
        Button("Remember This Date") {
          Task {
            await model.attempt { try model.core.service.setMembershipEnd(membership) }
            await check()
          }
        }
      }
      Section {
        Button("Allow Notices…") { Task { _ = await SystemNotices.ask() } }
      } footer: {
        Text("Xinu Host tells you when Xinu Bot stays down or a date is near.")
      }
    }
    .formStyle(.grouped)
    .frame(minWidth: 460, minHeight: 420)
    .toolbar {
      Button("Check Again", systemImage: "arrow.clockwise") { Task { await check() } }
        .disabled(isChecking)
    }
    .task {
      membership = model.core.service.membershipEnd ?? membership
      await check()
    }
    .confirmationDialog(
      "Revoke \(revoking.map { shownName($0.name) } ?? "")?",
      isPresented: .constant(revoking != nil), presenting: revoking
    ) { device in
      Button("Revoke", role: .destructive) { Task { await revoke(device) } }
      Button("Cancel", role: .cancel) { revoking = nil }
    } message: { _ in
      Text("It can no longer read, write or approve. To use it again you pair it anew.")
    }
  }

  private func check() async {
    isChecking = true
    defer { isChecking = false }
    await model.look()
    devices = (try? await model.core.devices()) ?? []
  }

  private func revoke(_ device: DeviceRecord) async {
    revoking = nil
    await model.attempt { try await model.core.revoke(device.id) }
    await check()
  }
}

struct HealthLine: View {
  let row: HealthRow

  var body: some View {
    Label {
      // Selectable, as one of them holds a command to copy.
      Text(row.sentence).textSelection(.enabled)
    } icon: {
      Image(systemName: symbol).foregroundStyle(colour).accessibilityLabel(word)
    }
  }

  private var symbol: String {
    switch row.weight {
    case .fine: "checkmark.circle"
    case .notice: "info.circle"
    case .fault: "exclamationmark.circle"
    case .critical: "exclamationmark.triangle.fill"
    }
  }
  private var word: String {
    switch row.weight {
    case .fine: "Fine"
    case .notice: "Note"
    case .fault: "Needs you"
    case .critical: "Serious"
    }
  }
  private var colour: Color {
    switch row.weight {
    case .fine: .green
    case .notice: .secondary
    case .fault: .orange
    case .critical: .red
    }
  }
}

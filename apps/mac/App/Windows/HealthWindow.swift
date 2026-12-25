import DaemonHost
import HelperCore
import SwiftUI
import XinuProtocol

struct HealthWindow: View {
  let model: HostModel
  /// Nil until the first look.
  @State private var devices: HostDevices?
  @State private var revoking: HostDevices.Device?
  @State private var membership = Date()
  @State private var isChecking = false

  private func rows(_ weights: HealthRow.Weight...) -> [HealthRow] {
    weights.flatMap { weight in model.rows.filter { $0.weight == weight } }
  }

  var body: some View {
    Form {
      state
      pairedDevices
      membershipDate
      notices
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
    .onChange(of: model.pendingRevocations) {
      Task { devices = await model.core.devices() }
    }
    .confirmationDialog(
      "Revoke \(revoking?.name ?? "")?",
      isPresented: .constant(revoking != nil), presenting: revoking
    ) { device in
      Button("Revoke", role: .destructive) { Task { await revoke(device) } }
      Button("Cancel", role: .cancel) { revoking = nil }
    } message: { device in
      Text(verbatim: warning(device))
    }
  }

  @ViewBuilder private var state: some View {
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
  }

  private var pairedDevices: some View {
    Section("Paired Devices") {
      if let devices {
        if let paired = devices.paired {
          if paired.isEmpty { Text("None").foregroundStyle(.secondary) }
          ForEach(paired) { pairedRow($0) }
        } else {
          Label(
            "Xinu Bot did not say which devices are paired. Check again once it runs.",
            systemImage: "questionmark.circle")
        }
        ForEach(devices.pending) { pendingRow($0) }
      } else {
        Text("Checking…").foregroundStyle(.secondary)
      }
    }
  }

  private func pairedRow(_ device: HostDevices.Device) -> some View {
    LabeledContent {
      Button("Revoke…", role: .destructive) { revoking = device }
        .accessibilityLabel("Revoke \(device.name)")
    } label: {
      Text(device.name)
      Text(device.canApprove ? "May approve" : "Cannot approve")
    }
  }

  private func pendingRow(_ device: HostDevices.Device) -> some View {
    LabeledContent {
      Text("Revocation pending")
    } label: {
      Text(device.name)
      Text("This Mac takes nothing from it any more. Xinu Bot is told as soon as it answers.")
    }
  }

  private var membershipDate: some View {
    Section("Developer Membership") {
      DatePicker("Ends on", selection: $membership, displayedComponents: .date)
      Button("Remember This Date") {
        Task {
          await model.attempt { try model.core.service.setMembershipEnd(membership) }
          await check()
        }
      }
    }
  }

  private var notices: some View {
    Section {
      Button("Allow Notices…") { Task { _ = await SystemNotices.ask() } }
    } footer: {
      Text("Xinu Host tells you when Xinu Bot stays down or a date is near.")
    }
  }

  /// While it is not known what else is paired, the device counts as the last one that opens the vault.
  private func warning(_ device: HostDevices.Device) -> String {
    (devices ?? HostDevices(pending: [])).revocationWords(device)
  }

  private func check() async {
    isChecking = true
    defer { isChecking = false }
    await model.look()
    devices = await model.core.devices()
  }

  private func revoke(_ device: HostDevices.Device) async {
    revoking = nil
    await model.attempt { try await model.core.revoke(device.id) }
    await check()
  }
}

struct HealthLine: View {
  let row: HealthRow

  var body: some View {
    Label {
      if let title = row.title { Text(title) }
      // Selectable, as one of them holds a command to copy.
      Text(row.sentence).foregroundStyle(row.title == nil ? .primary : .secondary)
        .textSelection(.enabled)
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

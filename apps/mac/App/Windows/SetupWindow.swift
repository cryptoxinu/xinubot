import HelperCore
import ServiceManagement
import SwiftUI

/// What makes this installation safe, step by step. It tells the owner what to do and changes no account itself.
struct SetupWindow: View {
  let model: HostModel
  @State private var name = HostConfig.enteredName ?? ""
  @State private var isChecking = false
  @Environment(\.openWindow) private var openWindow

  var body: some View {
    Form {
      Section {
        ForEach(model.setup ?? []) { step in
          SetupLine(step: step)
          if !step.isDone || step.isAlwaysOpen { action(step.id) }
        }
      } header: {
        Text(setupHeadline(model.setup))
      } footer: {
        Text(
          "Use this account for Xinu Bot only, and leave it logged in behind the lock. It does not have to be the one "
            + "at the screen. After a restart of this Mac somebody has to log it in here again. An update "
            + "needs a working private connection and your approval."
        )
      }
      if let source = Bundle.main.object(forInfoDictionaryKey: "XinuRepository") as? String,
        !source.isEmpty
      {
        PrivateUpdates(source: source)
      }
    }
    .formStyle(.grouped)
    .frame(minWidth: 480, minHeight: 460)
    .toolbar {
      Button("Check Again", systemImage: "arrow.clockwise") { Task { await check() } }
        .disabled(isChecking)
    }
    .task { await check() }
  }

  @ViewBuilder private func action(_ step: String) -> some View {
    switch step {
    case "admins":
      if let names = model.inputs.administrators {
        Button("Confirm \(listed(names))…") {
          Task {
            await model.attempt { _ = try await model.core.service.confirmAdministrators(names) }
            await check()
          }
        }
      }
    case "login":
      Button("Open Login Items…") { SMAppService.openSystemSettingsLoginItems() }
    case "permissions":
      Button("Open Permissions…") { openWindow(id: HostWindow.permissions.rawValue) }
    case "address" where takesName:
      LabeledContent("Name of this Mac") {
        TextField("Name of this Mac", text: $name, prompt: Text("mac.example.net:47615"))
          .labelsHidden()
          .onSubmit(remember)
        Button("Use", action: remember).disabled(!HostAddress.isName(name))
      }
    default: EmptyView()
    }
  }

  /// Only where the private-network client does not answer this account itself.
  private var takesName: Bool {
    switch model.inputs.address.route {
    case .notKnown, .entered: true
    case .published, .notPublished: false
    }
  }

  private func remember() {
    guard HostAddress.isName(name) else { return }
    HostConfig.enteredName = name
    Task { await check() }
  }

  private func check() async {
    isChecking = true
    defer { isChecking = false }
    await model.look()
  }
}

struct SetupLine: View {
  let step: SetupStep

  var body: some View {
    Label {
      Text(step.title)
      // Selectable, as some of them hold a command to copy.
      if !step.isDone { Text(step.sentence).foregroundStyle(.secondary).textSelection(.enabled) }
    } icon: {
      Image(systemName: symbol).foregroundStyle(step.isDone ? .green : .orange)
        .accessibilityLabel(word)
    }
  }

  private var symbol: String {
    switch step.state {
    case .done: "checkmark.circle"
    case .unverified: "questionmark.circle"
    case .open: "circle"
    }
  }
  private var word: String {
    switch step.state {
    case .done: "Done"
    case .unverified: "Unverified"
    case .open: "To do"
    }
  }
}

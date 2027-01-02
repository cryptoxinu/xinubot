import AppKit
import DaemonHost
import HelperCore
import ServiceManagement
import SwiftUI
import XinuProtocol
import XinuWords

enum HostWindow: String {
  case setup, pairing, health, backup, export, permissions, secrets, print, mac, helper
}

struct HostMenu: View {
  let model: HostModel
  let stop: () -> Void
  @Environment(\.openWindow) private var openWindow

  var body: some View {
    Text("Xinu Bot: \(model.headline)")
    if let reason = model.reason { Text(reason) }
    if model.waiting > 0 { Text("Waiting for you: \(model.waiting)") }
    Divider()
    control
    if model.needsLoginApproval {
      Button("Allow at Login…") { SMAppService.openSystemSettingsLoginItems() }
    }
    Divider()
    Button((model.stepsLeft ?? 0) == 0 ? "Setup…" : "Finish Setup (\(model.stepsLeft ?? 0) left)…")
    {
      open(.setup)
    }
    Button("Pair a Device…") { open(.pairing) }.disabled(model.state != .serving)
    Button("Health…") { open(.health) }
    Button("Backup…") { open(.backup) }
    Button("Open an Export…") { open(.export) }
    if !model.isHosted { Button("The Bot’s Mac…") { open(.mac) } }
    if model.helper != nil {
      Button("Help Another Mac’s Bots…") { open(.helper) }.disabled(model.isStopped)
    }
    if !model.isHosted { Button("Permissions…") { open(.permissions) } }
    Button("Keys and Passwords…") { open(.secrets) }
    Button("Print the Page for Loss…") { open(.print) }
    Divider()
    connection
    link
    if model.state != .stopped && model.state != .stopping {
      Button("Stop Everything…", action: stop)
    }
    Button("Quit Xinu Host") { NSApp.terminate(nil) }
  }

  /// Which relay carries what finds no direct way, and how this Mac stands with each (R-353).
  @ViewBuilder private var connection: some View {
    if let relays = model.inputs.relays {
      Menu("Connection") {
        ForEach(relays.choices, id: \.rawValue) { choice in
          let isChosen = Binding(
            get: { relays.choice == choice },
            set: { if $0 { Task { await model.connect(by: choice) } } })
          Toggle(choice.name, isOn: isChosen).disabled(model.isConnecting)
        }
        if !relays.choices.isEmpty { Divider() }
        if model.isConnecting { Text("Trying it first…") }
        Text(relays.freeLine)
        if let line = relays.ownLine { Text(line) }
        if let spend = relays.spend { Text(spend.used) }
      }
    }
  }

  /// It only cuts the access. Stop comes first when something must end (docs/operations/stop-and-isolate.md).
  @ViewBuilder private var link: some View {
    if model.inputs.link == .isolated {
      Text("Isolated: no device reaches this Mac")
      Button("Connect Again") { Task { await model.rejoin() } }
    } else if model.inputs.link != nil {
      Button("Isolate") { Task { await model.isolate() } }
    }
  }

  @ViewBuilder private var control: some View {
    if model.state == .stopping {
      EmptyView()
    } else if model.isStopped {
      Button("Start…") { Task { await model.startAgain() } }
    } else if case .down = model.state {
      Button("Try Again") { Task { await model.tryAgain() } }
    } else if case .waitsForOwner = model.state {
      Button("Go On with the Restore…") { open(.backup) }
    } else if model.isPaused {
      if model.backup.isAsking {
        readReport
      } else {
        Button("Resume…") { Task { await model.resume() } }
      }
    } else {
      // Resumed from a phone, and not read yet.
      if model.backup.isAsking { readReport }
      if model.pauseFailed { Text("Xinu Bot did not answer. Stop it if it must not go on.") }
      Button("Pause") { Task { await model.pause() } }.disabled(model.state != .serving)
    }
  }

  private var readReport: some View {
    Button("Read What the Restore Changed…") { open(.backup) }
  }

  private func open(_ window: HostWindow) {
    openWindow(id: window.rawValue)
    NSApp.activate()
  }
}

import HelperCore
import SwiftUI

/// One switch for each thing the Mac lends to Xinu Bot. All are off at first.
struct PermissionsWindow: View {
  let model: HostModel
  @State private var on: Set<String> = []
  @State private var busy: String?

  var body: some View {
    Form {
      Section {
        ForEach(Switches.namespaces, id: \.self) { row($0) }
      } footer: {
        Text(
          "Reading and writing go together. Xinu Bot still asks you before it sends or changes something."
        )
      }
      if on.contains("apple.messages") {
        Section {
          row(Switches.textGrants)
        } footer: {
          Text("Lets a standing permission you signed send texts without asking each time.")
        }
      }
    }
    .formStyle(.grouped)
    .frame(minWidth: 460, minHeight: 420)
    .onAppear(perform: read)
  }

  @ViewBuilder private func row(_ name: String) -> some View {
    let isBuilt = model.available.contains(name) || name == Switches.textGrants
    LabeledContent {
      if on.contains(name) {
        Button("Turn Off") {
          Task {
            await model.attempt { try model.core.service.switches.turnOff(name) }
            read()
          }
        }
      } else {
        Button("Grant…") { Task { await grant(name) } }.disabled(!isBuilt || busy != nil)
      }
    } label: {
      Text(namespaceTitle(name))
      Text(!isBuilt ? "Not in this version yet" : on.contains(name) ? "On" : "Off")
    }
  }

  private func grant(_ name: String) async {
    busy = name
    defer { busy = nil }
    await model.attempt { _ = try await model.core.service.switches.turnOn(name) }
    read()
  }

  private func read() {
    let switches = model.core.service.switches
    on = Set((Switches.namespaces + [Switches.textGrants]).filter(switches.isOn))
  }
}

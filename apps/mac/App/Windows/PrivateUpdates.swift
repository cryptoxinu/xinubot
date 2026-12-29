import DaemonHost
import SwiftUI

/// Only this Mac's account sees the token. A failed check leaves the old reader in place.
struct PrivateUpdates: View {
  let source: String
  @State private var key = ""
  @State private var expires = Date.now.addingTimeInterval(30 * 86400)
  @State private var confirmed = false
  @State private var busy = false
  @State private var result: String?
  @AppStorage("privateUpdatesExpire") private var saved: Double = 0
  private var reader: UpdateReader {
    UpdateReader(source: source, run: RunFolder(data: DataRoot.folder))
  }

  var body: some View {
    Section("Private Updates") {
      if saved > 0 {
        let until = Date(timeIntervalSince1970: saved)
        Text(
          UpdateReader.warning(until: until)
            ?? "Access expires on \(until.formatted(date:.abbreviated,time:.omitted)).")
      }
      Text(
        "Use a separate fine-grained token for this Mac. Give it read access to Contents for \(source)-updates alone. Leave every other permission off except required metadata."
      )
      SecureField("Read-only token", text: $key)
      DatePicker("Expires on", selection: $expires, in: Date.now..., displayedComponents: .date)
      Toggle("I checked the permissions and expiry date in GitHub", isOn: $confirmed)
      Button(saved > 0 ? "Check and Renew" : "Check and Connect") {
        Task { await connect() }
      }.disabled(key.isEmpty || !confirmed || busy)
      if saved > 0 {
        Button("Disconnect", role: .destructive) {
          do {
            try reader.disconnect()
            saved = 0
            key = ""
            confirmed = false
            result = "Disconnected. Revoke the token in GitHub too."
          } catch { result = "The token could not be removed. Revoke it in GitHub." }
        }.disabled(busy)
      }
      if busy { ProgressView("Checking private access…") }
      if let result { Text(result) }
    }
    .onDisappear { key = "" }
  }

  private func connect() async {
    busy = true
    defer { busy = false }
    let token = key
    let date = expires
    key = ""
    confirmed = false
    do {
      try await reader.connect(token)
      saved = date.timeIntervalSince1970
      result =
        "Connected. Open Updates on your device to see the latest offer. You can revoke the old token now."
    } catch {
      result =
        "Nothing changed. Check your connection, the private repository and the token. Then try again."
    }
  }
}

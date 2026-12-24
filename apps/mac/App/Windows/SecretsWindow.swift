import AppKit
import HelperCore
import SwiftUI
import UniformTypeIdentifiers
import XinuProtocol

/// What is typed, for as short a time as possible (rule 10).
@MainActor @Observable
final class SecretForm {
  enum Kind: String, CaseIterable, Identifiable {
    case provider = "Model provider"
    case hook = "Incoming webhook"
    case connector = "Connection"
    case mcp = "Tool server"
    case push = "Apple push key"
    var id: Self { self }
  }
  nonisolated static let life: Double = 120

  var kind = Kind.provider
  var name = ""
  var entry = ""
  var value = "" { didSet { if value != oldValue { valueChanged() } } }
  private(set) var saved: String?
  @ObservationIgnored private let clock: any HostClock
  @ObservationIgnored private var ending: Task<Void, Never>?

  init(clock: any HostClock = SystemClock()) { self.clock = clock }

  var secretName: String {
    switch kind {
    case .provider: "provider.\(name)"
    case .hook: "hook.\(name)"
    case .connector: "connector.\(name)"
    case .mcp: "mcp.\(name)"
    case .push: "push.apns"
    }
  }
  var isComplete: Bool {
    SecretName(secretName) != nil && (kind != .connector || !entry.isEmpty)
  }

  func save(_ text: String? = nil, to secrets: Secrets) throws {
    defer { clear() }
    let text = JSONValue.string(text ?? value)
    let isBundle = kind == .connector
    try secrets.put(
      secretName, isBundle ? .object(["entry": .string(entry), "value": text]) : text)
    saved = secretName
  }

  func clear() {
    ending?.cancel()
    ending = nil
    value = ""
  }

  private func valueChanged() {
    guard !value.isEmpty else { return }
    saved = nil
    guard ending == nil else { return }
    let clock = clock
    ending = Task { [weak self] in
      guard (try? await clock.sleep(seconds: Self.life)) != nil else { return }
      self?.clear()
    }
  }
}

/// What the Keychain holds, or that it did not say.
enum StoredList: Equatable {
  case reading
  case known([StoredSecret])
  case locked, failed

  init(_ secrets: Secrets) {
    do {
      self = .known(try secrets.list())
    } catch let failure as HelperFailure where failure.code == .hostLocked {
      self = .locked
    } catch {
      self = .failed
    }
  }

  var secrets: [StoredSecret] { if case .known(let secrets) = self { secrets } else { [] } }
  var note: String? {
    switch self {
    case .reading: "Checking…"
    case .known(let secrets): secrets.isEmpty ? "Nothing is stored yet." : nil
    case .locked: "The Keychain opens once this account was unlocked after the start of the Mac."
    case .failed: "What is stored could not be read. Close this window and open it again."
    }
  }
}

struct SecretsWindow: View {
  let model: HostModel
  @State private var form = SecretForm()
  @State private var stored = StoredList.reading
  @State private var isChoosing = false
  @State private var removing: StoredSecret?

  var body: some View {
    Form {
      Section("Add or Replace") {
        Picker("For", selection: $form.kind) {
          ForEach(SecretForm.Kind.allCases) { Text($0.rawValue).tag($0) }
        }
        if form.kind != .push { TextField("Name", text: $form.name) }
        if form.kind == .connector { TextField("Entry", text: $form.entry) }
        SecureField("Key or password", text: $form.value)
        HStack {
          Button("Choose File…") { isChoosing = true }.disabled(!form.isComplete)
          Spacer()
          if let saved = form.saved { Text("Saved \(saved)").foregroundStyle(.secondary) }
          Button("Save") { save() }.disabled(!form.isComplete || form.value.isEmpty)
            .keyboardShortcut(.defaultAction)
        }
      }
      Section {
        if let note = stored.note { Text(note).foregroundStyle(.secondary) }
        ForEach(stored.secrets) { secret in
          LabeledContent {
            if SecretName(secret.name)?.mayDelete == true {
              Button("Remove…", role: .destructive) { removing = secret }
                .accessibilityLabel("Remove \(secret.name)")
            }
          } label: {
            Text(secret.name)
            if let changed = secret.changed {
              Text("Changed \(changed.formatted(date: .abbreviated, time: .shortened))")
            }
          }
        }
      } header: {
        Text("Stored")
      } footer: {
        Text("Values stay in the Keychain of this Mac and are never shown.")
      }
    }
    .formStyle(.grouped)
    .frame(minWidth: 460, minHeight: 420)
    .background(PrivateWindow())
    .onAppear(perform: read)
    .onDisappear { form.clear() }
    .onReceive(NotificationCenter.default.publisher(for: NSWindow.didResignKeyNotification)) { _ in
      form.clear()
    }
    .fileImporter(isPresented: $isChoosing, allowedContentTypes: [.data]) { file in
      Task { await model.attempt { try load(file.get()) } }
    }
    .confirmationDialog(
      "Remove \(removing?.name ?? "")?", isPresented: .constant(removing != nil),
      presenting: removing
    ) { secret in
      Button("Remove", role: .destructive) { remove(secret) }
      Button("Cancel", role: .cancel) { removing = nil }
    } message: { _ in
      Text("What uses it stops working until you enter it again.")
    }
  }

  private var secrets: Secrets { model.core.service.secrets }
  private func read() { stored = StoredList(secrets) }

  private func save() {
    Task {
      await model.attempt { try form.save(to: secrets) }
      read()
    }
  }

  private func load(_ file: URL) throws {
    let handle = try FileHandle(forReadingFrom: file)
    defer { try? handle.close() }
    let data = try handle.read(upToCount: Secrets.largest + 1) ?? Data()
    guard let text = String(data: data, encoding: .utf8) else {
      throw HelperFailure(.invalidArgument, "the file holds no text")
    }
    try form.save(text, to: secrets)
    read()
  }

  private func remove(_ secret: StoredSecret) {
    removing = nil
    Task {
      await model.attempt { try secrets.delete(secret.name) }
      read()
    }
  }
}

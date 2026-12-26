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

  /// The companies whose key alone makes a sign-in, by the name under which the daemon looks for it.
  nonisolated static let companies = [
    Company(name: "anthropic", title: "Claude"),
    Company(name: "openai", title: "OpenAI"),
    Company(name: "google", title: "Google"),
  ]
  struct Company: Sendable, Equatable { let name, title: String }

  /// A name of one kind means nothing to another.
  var kind = Kind.provider { didSet { if kind != oldValue { name = "" } } }
  var name = ""
  var entry = ""
  /// The two names that Apple gives with a push key. Neither is secret.
  var keyId = ""
  var teamId = ""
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
    guard SecretName(secretName) != nil else { return false }
    return switch kind {
    case .connector: !entry.isEmpty
    case .push: Self.isAppleName(keyId) && Self.isAppleName(teamId)
    default: true
    }
  }
  private static func isAppleName(_ text: String) -> Bool {
    text.wholeMatch(of: /[A-Z0-9]{10}/) != nil
  }

  /// The daemon makes a sign-in of the key. What may use it is signed, and that is done on the phone.
  var nextStep: String? {
    guard let saved, saved.hasPrefix("provider.") else { return nil }
    guard Self.companies.contains(where: { "provider.\($0.name)" == saved }) else {
      return "The sign-in that had this key uses the new one."
    }
    return "Next, on your iPhone: open “Sign-ins” under “Models”, and tap “Allow” at this key. "
      + "Without that nothing uses it."
  }

  /// The keys of other sign-ins, which were made on the phone. Here they can only be replaced, as a key under a name that
  /// no sign-in has would lie here and do nothing.
  static func others(_ stored: [StoredSecret], _ names: KeyNames) -> [Company] {
    let known = companies.map { "provider.\($0.name)" }
    return stored.filter { $0.name.hasPrefix("provider.") && !known.contains($0.name) }
      .map {
        Company(name: String($0.name.dropFirst("provider.".count)), title: names.title(of: $0))
      }
      .sorted { ($0.title, $0.name) < ($1.title, $1.name) }
  }

  func save(_ text: String? = nil, to secrets: Secrets) throws {
    defer { clear() }
    let text = text ?? value
    let stored: JSONValue =
      switch kind {
      case .connector: .object(["entry": .string(entry), "value": .string(text)])
      case .push: .string(try pushKey(text))
      default: .string(text)
      }
    try secrets.put(secretName, stored)
    saved = secretName
  }

  /// The form in which the daemon reads it.
  private func pushKey(_ text: String) throws -> String {
    let parts = ["keyId": keyId, "teamId": teamId, "key": text]
    let encoder = JSONEncoder()
    encoder.outputFormatting = .sortedKeys
    return String(decoding: try encoder.encode(parts), as: UTF8.self)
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
  @State private var names = KeyNames()
  @State private var isChoosing = false
  @State private var removing: StoredSecret?

  var body: some View {
    Form {
      Section("Add or Replace") {
        Picker("For", selection: $form.kind) {
          ForEach(SecretForm.Kind.allCases) { Text($0.rawValue).tag($0) }
        }
        if form.kind == .provider {
          Picker("Company", selection: $form.name) {
            Text("Choose…").tag("")
            ForEach(SecretForm.companies, id: \.name) { Text($0.title).tag($0.name) }
            ForEach(SecretForm.others(stored.secrets, names), id: \.name) {
              Text(verbatim: $0.title).tag($0.name)
            }
          }
          Text("The key of another company is added on your iPhone, under “Sign-ins”.")
            .font(.callout).foregroundStyle(.secondary)
        } else if form.kind != .push {
          TextField("Name", text: $form.name)
        }
        if form.kind == .connector { TextField("Entry", text: $form.entry) }
        if form.kind == .push {
          TextField("Key ID", text: $form.keyId)
          TextField("Team ID", text: $form.teamId)
          Text("Choose the .p8 file that Apple gave you. Apple shows both IDs beside the key.")
            .font(.callout).foregroundStyle(.secondary)
        }
        SecureField("Key or password", text: $form.value)
        HStack {
          Button("Choose File…") { isChoosing = true }.disabled(!form.isComplete)
          Spacer()
          if let saved = form.saved {
            Text(verbatim: names.purpose(of: saved).map { "Saved: \($0)" } ?? "Saved")
              .foregroundStyle(.secondary)
          }
          Button("Save") { save() }.disabled(!form.isComplete || form.value.isEmpty)
            .keyboardShortcut(.defaultAction)
        }
        if let step = form.nextStep { Text(step).font(.callout).foregroundStyle(.secondary) }
      }
      Section {
        if let note = stored.note { Text(note).foregroundStyle(.secondary) }
        ForEach(stored.secrets) { secret in
          LabeledContent {
            if SecretName(secret.name)?.mayDelete == true {
              Button("Remove…", role: .destructive) { removing = secret }
                .accessibilityLabel(Text(verbatim: "Remove \(names.title(of: secret))"))
            }
          } label: {
            Text(verbatim: names.title(of: secret))
            // The title of any other one ends with its day.
            if let changed = secret.changed, names.purpose(of: secret.name) != nil {
              Text("Changed \(changed.formatted(date: .abbreviated, time: .shortened))")
            }
          }
          .accessibilityIdentifier(secret.name)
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
    .task { await askNames() }
    .onDisappear { form.clear() }
    .onReceive(NotificationCenter.default.publisher(for: NSWindow.didResignKeyNotification)) { _ in
      form.clear()
    }
    .fileImporter(isPresented: $isChoosing, allowedContentTypes: [.data]) { file in
      Task {
        await model.attempt { try load(file.get()) }
        await tellDaemon()
      }
    }
    .confirmationDialog(
      Text(verbatim: "Remove “\(removing.map(names.title(of:)) ?? "")”?"),
      isPresented: .constant(removing != nil),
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
      await tellDaemon()
    }
  }

  /// Without a daemon the rows keep the words that need none.
  private func askNames() async {
    guard let daemon = try? model.core.daemon(),
      let said: SecretLabels = try? await daemon.call(.daemonSecretLabels, Nothing())
    else { return }
    names = KeyNames(said.items)
  }

  /// Without an answer it finds the key at its next start.
  private func tellDaemon() async {
    guard let saved = form.saved, saved.hasPrefix("provider."),
      let daemon = try? model.core.daemon()
    else { return }
    let _: Done? = try? await daemon.call(
      .daemonSecretTyped, XinuProtocol.SecretName(name: saved))
    await askNames()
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

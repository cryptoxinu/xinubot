import Look
import SwiftUI
import XinuCards
import XinuProtocol

/// A service that is connected with a key: one field that a paste fills and sends (rule 12).
struct KeyPage: View {
  let flow: ConnectionFlow

  var body: some View {
    AskSheet {
      VaultFace(service: flow.name)
      HeroWords(title: Text(verbatim: flow.name).exactly(), line: nil)
      Say(sentence, colour: Tint.ink)
    } buttons: {
      EntryBox(entries: flow.service?.entries ?? [Self.key]) { await flow.enter($0) }
      if let page = flow.service?.keyPage.flatMap({ URL(string: $0) }) {
        BigPill("Get a key", .pale, id: "key.get") { await flow.browse(page) }
      }
    }
  }

  private static let key = ServiceEntry(name: "key", label: "Key", secret: true)

  private var sentence: String {
    guard let entries = flow.service?.entries, entries.count > 1 else {
      return flow.sentence("key_missing")
    }
    return
      "\(flow.name) needs \(ConnectionWords.list(entries.filter { $0.optional != true }.map(\.label)))."
  }
}

/// What the owner pastes or types. It goes to the Mac at once and stays nowhere on this device.
struct EntryBox: View {
  let entries: [ServiceEntry]
  let send: ([String: String]) async -> Void
  @State private var typed: [String: String] = [:]
  @FocusState private var field: String?

  var body: some View {
    VStack(spacing: Space.ten) {
      ForEach(entries, id: \.name) { entry in
        VStack(alignment: .leading, spacing: Space.xs) {
          if entries.count > 1 {
            Text(verbatim: entry.label).font(Letters.small).foregroundStyle(Tint.text2)
              .accessibilityHidden(true)
          }
          box(entry)
        }
      }
      if isAlone, typed.values.allSatisfy(\.isEmpty) {
        PasteButton(payloadType: String.self) { words in
          guard let key = words.first, let entry = entries.first else { return }
          Task { @MainActor in await submit([entry.name: key]) }
        }
        .buttonBorderShape(.capsule).tint(Tint.ink).controlSize(.large)
        .accessibilityIdentifier("key.paste")
      } else {
        BigPill("Connect", id: "key.connect") { await submit(typed) }.disabled(!isWhole)
      }
    }
    .privacySensitive()
  }

  private var isAlone: Bool { entries.count == 1 }

  private var isWhole: Bool {
    entries.allSatisfy {
      $0.optional == true || $0.default != nil || !(typed[$0.name] ?? "").trimmed.isEmpty
    }
  }

  @ViewBuilder private func box(_ entry: ServiceEntry) -> some View {
    let text = Binding {
      typed[entry.name] ?? ""
    } set: {
      typed[entry.name] = $0
    }
    let name = entry.label.isEmpty ? "Paste or type it here" : entry.label
    let hint = Text(verbatim: isAlone ? "Paste or type it here" : (entry.default ?? ""))
    Group {
      if entry.secret {
        SecureField(text: text, prompt: hint) { Text(verbatim: name) }
      } else {
        TextField(text: text, prompt: hint) { Text(verbatim: name) }.plainEntry()
      }
    }
    .focused($field, equals: entry.name)
    .onSubmit { Task { if isWhole { await submit(typed) } } }
    .entryLook()
    .accessibilityIdentifier("entry.\(entry.name)")
  }

  private func submit(_ values: [String: String]) async {
    let whole = values.mapValues(\.trimmed).filter { !$0.value.isEmpty }
    typed = [:]
    guard !whole.isEmpty else { return }
    await send(whole)
  }
}

extension String {
  fileprivate var trimmed: String { trimmingCharacters(in: .whitespacesAndNewlines) }
}

import Look
import SwiftUI
import XinuCompat
import XinuProtocol
import XinuSync

/// What is typed into the fields of an item. It is only ever here: it goes to the Mac at once, or it is forgotten when
/// the app is no longer in front, or after two minutes.
struct Typed: Equatable {
  private(set) var values: [String: String] = [:]
  var isEmpty: Bool { values.values.allSatisfy(\.isEmpty) }

  subscript(_ field: String) -> String {
    get { values[field] ?? "" }
    set { values[field] = newValue }
  }

  mutating func forget() { values = [:] }

  func given(_ fields: [VaultWords.FieldRow]) -> [VaultGivenField] {
    fields.compactMap { field in
      let value = self[field.name].trimmingCharacters(in: .whitespacesAndNewlines)
      return value.isEmpty ? nil : VaultGivenField(name: field.name, value: value)
    }
  }

  func hasSecret(_ fields: [VaultWords.FieldRow]) -> Bool {
    let hidden = fields.filter(\.isSecret)
    return given(hidden.isEmpty ? fields : hidden).isEmpty == false
  }

  /// So long typed words wait for "Save" (rule 25).
  static let patience = Duration.seconds(120)
}

/// Why nothing real belongs in the vault yet.
struct NotYet: View {
  var body: some View {
    if let words = VaultWords.notYet {
      Text(verbatim: words).font(Letters.small).foregroundStyle(Tint.danger)
        .frame(maxWidth: .infinity, alignment: .leading)
        .accessibilityIdentifier("vault.not_yet")
    }
  }
}

/// What there is to say about an address while it is typed.
struct SiteNote: View {
  let typed: String

  var body: some View {
    if let words = VaultWords.siteNote(typed) {
      Text(verbatim: words).font(Letters.small).foregroundStyle(Tint.text2)
        .accessibilityIdentifier("vault.site.note")
    }
  }
}

struct MaskedFields: View {
  let fields: [VaultWords.FieldRow]
  let id: String
  @Binding var typed: Typed
  /// Whether what is typed goes into the vault.
  var isKept = true
  @Environment(VaultDesk.self) private var desk: VaultDesk?

  var body: some View {
    VStack(spacing: Space.ten) {
      ForEach(fields) { field in
        let name = VaultWords.entry(field.name)
        Group {
          if field.isSecret {
            SecureField(text: $typed[field.name]) { Text(verbatim: name) }
              .accessibilityLabel(Text(verbatim: "\(name), hidden"))
          } else {
            TextField(text: $typed[field.name]) { Text(verbatim: name) }.plainEntry()
          }
        }
        .entryLook().privacySensitive()
        .accessibilityIdentifier("\(id).\(field.name)")
      }
      if isKept { NotYet() }
    }
    .onChange(of: desk?.leaves) { typed.forget() }
    .onDisappear { typed.forget() }
    .task(id: typed.isEmpty) {
      guard !typed.isEmpty else { return }
      try? await Task.sleep(for: Typed.patience)
      if !Task.isCancelled { typed.forget() }
    }
  }
}

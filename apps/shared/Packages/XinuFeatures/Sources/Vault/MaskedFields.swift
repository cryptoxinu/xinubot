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

  /// What is secret goes exactly as it was typed: a space at its end can belong to it.
  func given(_ fields: [VaultWords.FieldRow]) -> [VaultGivenField] {
    fields.compactMap { field in
      let typed = self[field.name]
      let bare = typed.trimmingCharacters(in: .whitespacesAndNewlines)
      guard !bare.isEmpty else { return nil }
      return VaultGivenField(name: field.name, value: field.isSecret ? typed.asSecret : bare)
    }
  }

  func hasSecret(_ fields: [VaultWords.FieldRow]) -> Bool {
    let hidden = fields.filter(\.isSecret)
    return given(hidden.isEmpty ? fields : hidden).isEmpty == false
  }

  /// So long typed words wait for "Save" (rule 25).
  static let patience = Duration.seconds(120)
}

extension String {
  /// As it was typed. Only the end of the line goes that comes along when a whole line is copied.
  var asSecret: String { last?.isNewline == true ? String(dropLast()) : self }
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
  /// A login of a site: over its fields the system offers to fill in one from the app Passwords. That one asks the owner
  /// itself, and Xinu Bot learns only what it puts into these fields (L52a).
  var isLogin = false
  @Environment(VaultDesk.self) private var desk: VaultDesk?

  var body: some View {
    VStack(spacing: Space.ten) {
      ForEach(fields) { field in
        let name = VaultWords.entry(field.name)
        let label = Text(verbatim: name)
        let prompt = Compat.isPhone ? label.foregroundStyle(Tint.text2) : nil
        Group {
          if field.isSecret {
            SecureField(text: $typed[field.name], prompt: prompt) { label }
              .accessibilityLabel(Text(verbatim: "\(name), hidden"))
          } else {
            TextField(text: $typed[field.name], prompt: prompt) { label }.plainEntry()
          }
        }
        .modifier(FromPasswords(entry: isLogin ? VaultWords.loginEntry(field.name) : nil))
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

private struct FromPasswords: ViewModifier {
  let entry: LoginEntry?

  @ViewBuilder func body(content: Content) -> some View {
    if let entry { content.loginEntry(entry) } else { content }
  }
}

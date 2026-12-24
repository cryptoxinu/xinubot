import Look
import SwiftUI
import XinuCards
import XinuCompat
import XinuProtocol
import XinuSync

/// Puts something into the vault by hand: first what it is, then its fields.
struct VaultAdd: View {
  let workspace: Workspace
  /// With what was made.
  let done: (ItemId) -> Void
  @State private var kind: VaultKind?
  @Environment(\.dismiss) private var dismiss

  var body: some View {
    ScrollView {
      VaultAddView(kind: $kind) { given in
        let chip = try await workspace.secrets.save(given)
        workspace.secrets.refresh()
        done(chip.item)
      }
      .padding(.bottom, Space.xl)
    }
    .scrollDismissesKeyboard(.interactively)
    .safeAreaBar(edge: .top, spacing: 0) {
      HeaderBar {
        if kind != nil {
          RoundButton("Back", "chevron.left", id: "header.back") { kind = nil }
        } else if Compat.isPhone {
          RoundButton("Back", "chevron.left", id: "header.back") { dismiss() }
        }
        TitlePill(kind.map { LocalizedStringKey(VaultWords.kind($0)) } ?? "Add to the vault")
      }
      .padding(.bottom, Space.tight)
    }
    .background(Compat.isPhone ? Tint.canvas : Tint.side)
    .accessibilityElement(children: .contain).accessibilityIdentifier("vault.adding")
  }
}

struct VaultAddView: View {
  @Binding var kind: VaultKind?
  let save: (VaultGivenItem) async throws -> Void
  @State private var typed = Typed()
  @State private var title = ""
  @State private var site = ""
  @State private var space: Slug = VaultAddView.spaces[0]
  @State private var isSaving = false
  @State private var problem: String?

  /// The two that every installation has (R-1).
  static let spaces: [Slug] = ["personal", "work"]

  var body: some View {
    if let kind { form(kind) } else { kinds }
  }

  private var kinds: some View {
    VStack(spacing: 0) {
      ForEach(VaultKind.known, id: \.rawValue) { kind in
        Button {
          self.kind = kind
        } label: {
          ListRow(Text(verbatim: VaultWords.kind(kind))) {
            VaultFace(Self.face(kind), .small)
          } end: {
            Image(systemName: "chevron.right").font(Letters.chevron).foregroundStyle(Tint.faint)
              .accessibilityHidden(true)
          }
        }
        .buttonStyle(RowStyle()).accessibilityIdentifier("vault.kind.\(kind.rawValue)")
      }
    }
  }

  private static func face(_ kind: VaultKind) -> VaultFace.Kind {
    switch kind {
    case .login: .site(VaultWords.kind(kind))
    case .card, .bank: .card
    case .wifi, .code, .key, .recovery: .code
    default: .paper
    }
  }

  private func form(_ kind: VaultKind) -> some View {
    let fields = VaultWords.fields(kind)
    let hasSite = kind == .login || kind == .card
    return VStack(alignment: .leading, spacing: Space.l) {
      VStack(spacing: Space.ten) {
        TextField("Name", text: $title).entryLook().accessibilityIdentifier("vault.new.title")
        if hasSite {
          TextField(
            kind == .login ? "Its site, like shop.example" : "A shop where it is used", text: $site
          )
          .plainEntry().entryLook().accessibilityIdentifier("vault.new.site")
        }
      }
      MaskedFields(fields: fields, id: "vault.new", typed: $typed)
      Text("It goes to your Mac locked. Bots ask you each time until you choose something else.")
        .font(Letters.small).foregroundStyle(Tint.text2)
      Picker("Space", selection: $space) {
        ForEach(Self.spaces, id: \.self) { Text(verbatim: Words.space($0)).tag($0) }
      }
      .pickerStyle(.segmented).accessibilityIdentifier("vault.new.space")
      if let problem {
        Text(verbatim: problem).font(Letters.small).foregroundStyle(Tint.danger)
          .accessibilityIdentifier("vault.new.problem")
      }
      Pill("Save", size: .large, id: "vault.new.save") { send(kind, fields) }
        .disabled(isSaving || !typed.hasSecret(fields) || !(site.isEmpty || origin != nil))
    }
    .padding(.horizontal, Space.page).padding(.top, Space.l)
    .frame(maxWidth: Size.column)
  }

  private var origin: String? { VaultWords.origin(site) }

  private func send(_ kind: VaultKind, _ fields: [VaultWords.FieldRow]) {
    let name = title.trimmingCharacters(in: .whitespacesAndNewlines)
    let given = VaultGivenItem(
      kind: kind, title: name.isEmpty ? nil : name,
      site: origin.flatMap { URL(string: $0)?.host() }, fields: typed.given(fields), space: space)
    (isSaving, problem) = (true, nil)
    Task {
      defer { isSaving = false }
      do {
        try await save(given)
        typed.forget()
      } catch { problem = Words.problem(error) }
    }
  }
}

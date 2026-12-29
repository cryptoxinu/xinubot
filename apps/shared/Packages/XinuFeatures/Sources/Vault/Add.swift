import Look
import SwiftUI
import XinuCards
import XinuCompat
import XinuProtocol
import XinuSync

/// Puts something into the vault by hand: first what it is, then its fields.
struct VaultAdd: View {
  let workspace: Workspace
  /// With what was made, or nil when only another device can show that.
  let done: (ItemId?) -> Void
  /// Leads to what no device can show any more.
  let review: () -> Void
  @State private var kind: VaultKind?
  @State private var photo: ScannedPhoto?
  @State private var isElsewhere = false
  @State private var isUnseen = false
  @Environment(\.dismiss) private var dismiss
  @Environment(\.botFaces) private var bots

  /// `dropped`: what was dropped on the vault, which is read at once.
  init(
    workspace: Workspace, dropped: PickedItem? = nil, done: @escaping (ItemId?) -> Void,
    review: @escaping () -> Void
  ) {
    (self.workspace, self.done, self.review) = (workspace, done, review)
    _photo = State(initialValue: dropped.map { ScannedPhoto(item: $0) })
  }

  var body: some View {
    ScrollView {
      Group {
        if let photo {
          ScanPage(photo: photo.item) { scan, original in
            try await workspace.secrets.add(scan, original: original)
          } close: {
            self.photo = nil
          }
          .id(photo.id)
        } else {
          VaultAddView(
            kind: $kind, photo: VaultScan.isOn ? { photo = ScannedPhoto(item: $0) } : nil,
            bringsFile: LoginsFile.isOn && !workspace.isTryOut
          ) { given in
            let saved = try await workspace.secrets.add(given) { item in
              VaultWords.again(item) { slug in bots.first { $0.slug == slug }?.name ?? slug }
            }
            workspace.secrets.refresh()
            if let chip = saved.chip {
              done(chip.item)
            } else {
              (isElsewhere, isUnseen) = (!saved.isUnseen, saved.isUnseen)
            }
          }
        }
      }
      .padding(.bottom, Space.xl)
    }
    .alert("Saved", isPresented: $isElsewhere) {
      Button("OK") { done(nil) }
    } message: {
      Text(verbatim: VaultWords.savedElsewhere)
    }
    .alert("Saved", isPresented: $isUnseen) {
      Button("Review") {
        done(nil)
        review()
      }
      Button("Later", role: .cancel) { done(nil) }
    } message: {
      Text(verbatim: VaultWords.savedUnseen)
    }
    .scrollDismissesKeyboard(.interactively)
    .safeAreaBar(edge: .top, spacing: 0) {
      HeaderBar {
        if kind != nil || photo != nil {
          RoundButton("Back", "chevron.left", id: "header.back") { (kind, photo) = (nil, nil) }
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

private struct ScannedPhoto: Identifiable {
  let id = UUID()
  let item: PickedItem
}

struct VaultAddView: View {
  @Binding var kind: VaultKind?
  /// Takes a photo to read it instead. Nil while that is switched off.
  var photo: ((PickedItem) -> Void)?
  /// Whether the export of another password manager can be read here.
  var bringsFile = false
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
      if let photo { ScanSources(pick: photo) }
      if bringsFile { OtherManager() }
      ForEach(VaultKind.known, id: \.rawValue) { kind in
        Button {
          self.kind = kind
        } label: {
          ListRow(Text(verbatim: VaultWords.kind(kind))) {
            VaultFace(VaultWords.face(kind, VaultWords.kind(kind)), .small)
          } end: {
            Image(systemName: "chevron.right").font(Letters.chevron).foregroundStyle(Tint.faint)
              .accessibilityHidden(true)
          }
        }
        .buttonStyle(RowStyle()).accessibilityIdentifier("vault.kind.\(kind.rawValue)")
      }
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
          SiteNote(typed: site)
        }
      }
      MaskedFields(fields: fields, id: "vault.new", typed: $typed, isLogin: kind == .login)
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
      site: origin, fields: typed.given(fields), space: space)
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

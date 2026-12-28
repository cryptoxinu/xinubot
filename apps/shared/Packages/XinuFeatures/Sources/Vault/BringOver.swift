import Look
import SwiftUI
import XinuCompat
import XinuProtocol
import XinuSync

/// Several logins at once, from the app Passwords into the vault (L52b). The owner chooses them there, and unticks here
/// what is not to come along.
public enum BringOver {
  /// What opens it: trial E12, which shows on a real iPhone and a real Mac that only the entries that were chosen arrive.
  /// The system offers Xinu Bot there only once the app has an extension that says so, which comes with that trial.
  public static let isOn = false
}

/// The list while it is open. The passwords are here and nowhere else, and they go with it.
@MainActor @Observable final class BroughtList: Identifiable {
  private(set) var logins: [BroughtLogin]
  let leftOut: Int
  /// Choosing it in Passwords was the choice, so each one is ticked.
  var ticked: Set<Int>
  private(set) var saved = 0
  private(set) var isSaving = false
  private(set) var problem: String?

  init(_ brought: PasswordsTransfer.Brought) {
    logins = brought.logins
    leftOut = brought.leftOut
    ticked = Set(brought.logins.map(\.id))
  }

  /// So long the list waits for the owner.
  static let patience = Duration.seconds(600)

  func site(_ login: BroughtLogin) -> String? {
    login.site.flatMap { VaultWords.origin($0.absoluteString) }
  }

  func given(_ login: BroughtLogin, space: Slug) -> VaultGivenItem {
    var fields = [VaultGivenField(name: "password", value: login.password)]
    if !login.user.isEmpty {
      fields.insert(VaultGivenField(name: "user", value: login.user), at: 0)
    }
    if let seed = login.seed { fields.append(VaultGivenField(name: "seed", value: seed)) }
    return VaultGivenItem(
      kind: .login, title: login.title.isEmpty ? nil : login.title, site: site(login),
      fields: fields, space: space)
  }

  /// One after another. Each goes from the list once the Mac has it, so after a failure the rest is still there to try.
  func save(space: Slug, _ add: (VaultGivenItem) async throws -> Void) async {
    guard !isSaving else { return }
    (isSaving, problem) = (true, nil)
    defer { isSaving = false }
    for login in logins where ticked.contains(login.id) {
      do {
        try await add(given(login, space: space))
        logins.removeAll { $0.id == login.id }
        saved += 1
      } catch {
        problem = Words.problem(error)
        return
      }
    }
    forget()
  }

  func forget() { (logins, ticked) = ([], []) }
}

struct BringOverSheet: View {
  let list: BroughtList
  let close: () -> Void
  @State private var space: Slug = VaultAddView.spaces[0]
  @Environment(VaultDesk.self) private var desk: VaultDesk?

  var body: some View {
    FittedSheet(id: "vault.bring") {
      BringOverView(list: list, space: $space)
    } foot: { _ in
      BringOverFoot(list: list, save: save, close: close)
    }
    .onChange(of: desk?.leaves) { close() }
    .onDisappear { list.forget() }
    .task {
      try? await Task.sleep(for: BroughtList.patience)
      if !Task.isCancelled { close() }
    }
  }

  private func save() {
    guard let desk else { return }
    Task {
      await list.save(space: space) { given in
        try await desk.add(given) { "Keep “\($0.title)” on Always" }
      }
      desk.refresh()
    }
  }
}

struct BringOverView: View {
  @Bindable var list: BroughtList
  @Binding var space: Slug

  var body: some View {
    VStack(alignment: .leading, spacing: Space.l) {
      CardHead(Text(verbatim: title), line: Text(verbatim: line))
      if !list.logins.isEmpty {
        VStack(alignment: .leading, spacing: Space.ten) {
          ForEach(list.logins) { login in
            CheckLine(words(login), isOn: tick(login.id))
              .font(Letters.second).multilineTextAlignment(.leading)
              .accessibilityIdentifier("bring.\(login.id)")
          }
        }
        .disabled(list.isSaving)
        Picker("Space", selection: $space) {
          ForEach(VaultAddView.spaces, id: \.self) { Text(verbatim: Words.space($0)).tag($0) }
        }
        .pickerStyle(.segmented).disabled(list.isSaving)
      }
      if let problem = list.problem {
        Text(verbatim: problem).font(Letters.small).foregroundStyle(Tint.danger)
          .accessibilityIdentifier("bring.problem")
      }
    }
  }

  private var title: String {
    if !list.logins.isEmpty { return "Put these into your vault?" }
    return list.saved == 0 ? "Nothing to keep here" : "They are in your vault"
  }

  private var line: String {
    let left =
      list.leftOut == 0
      ? "" : " \(list.leftOut) without a password, like a passkey, cannot be kept."
    if !list.logins.isEmpty {
      return "They came from Passwords. What you untick is forgotten." + left
    }
    return
      (list.saved == 0
      ? "There was no login with a password in it."
      : "Bots ask you each time until you choose something else.") + left
  }

  private func words(_ login: BroughtLogin) -> Text {
    let site = list.site(login) ?? "No address"
    let name = login.title.isEmpty ? site : login.title
    return Text(verbatim: name) + Text(verbatim: "\n\(site)").foregroundStyle(Tint.text2)
  }

  private func tick(_ id: Int) -> Binding<Bool> {
    Binding(
      get: { list.ticked.contains(id) },
      set: { if $0 { list.ticked.insert(id) } else { list.ticked.remove(id) } })
  }
}

struct BringOverFoot: View {
  let list: BroughtList
  let save: () -> Void
  let close: () -> Void

  var body: some View {
    Group {
      if list.logins.isEmpty {
        Pill("Done", size: .large, id: "bring.done", action: close)
      } else {
        Pill("Put into the vault", size: .large, id: "bring.save", action: save)
          .disabled(list.isSaving || list.ticked.isEmpty)
      }
    }
    .padding(.top, Space.page)
  }
}

/// Takes the transfer when the system opens the app with one.
struct BringsPasswords: ViewModifier {
  let workspace: Workspace
  @State private var list: BroughtList?

  @ViewBuilder func body(content: Content) -> some View {
    if BringOver.isOn, !workspace.isTryOut {
      content
        .onContinueUserActivity(PasswordsTransfer.activity) { activity in
          Task {
            guard let brought = try? await PasswordsTransfer.take(activity) else { return }
            list = BroughtList(brought)
          }
        }
        .sheet(item: $list) { its in BringOverSheet(list: its) { list = nil }.sheetLook() }
    } else {
      content
    }
  }
}

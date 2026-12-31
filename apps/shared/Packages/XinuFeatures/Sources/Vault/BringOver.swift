import Look
import SwiftUI
import XinuCards
import XinuCompat
import XinuProtocol
import XinuSync

/// Several logins at once, from the app Passwords into the vault (L52b). The owner chooses them there, and unticks here
/// what is not to come along.
public enum BringOver {
  /// What opens it: trial E12, which shows on a real iPhone and a real Mac that only the entries that were chosen arrive.
  /// The system offers Xinu Bot there only with the extension of `transfer.yml`. A build has both or neither, and only one
  /// that was made with XINU_TRANSFER=YES has them.
  public static let isOn =
    Bundle.main.object(forInfoDictionaryKey: "XinuTakesLogins") as? Bool ?? false
}

/// One entry that is to become an item of the vault. It is in memory only.
struct BroughtItem: Equatable, Sendable, Identifiable {
  let id: Int
  let kind: VaultKind
  let title: String
  /// Its address, in the form in which a page is compared with it.
  let site: String?
  let fields: [VaultGivenField]
  /// What the vault has no field for. It becomes a note of its own.
  let note: String?

  init(
    id: Int, kind: VaultKind, title: String, site: String?, values: [(name: String, value: String)],
    note: String?
  ) {
    self.id = id
    self.kind = kind
    self.title = title.trimmingCharacters(in: .whitespacesAndNewlines)
    self.site = site
    fields = values.filter { !$0.value.isEmpty }.map {
      VaultGivenField(name: $0.name, value: $0.value)
    }
    self.note = note
  }

  init(_ login: BroughtLogin) {
    self.init(
      id: login.id, kind: .login, title: login.title,
      site: login.site.flatMap { VaultWords.origin($0.absoluteString) },
      values: [("user", login.user), ("password", login.password), ("seed", login.seed ?? "")],
      note: nil)
  }

  /// What is still to do once the item itself is in the vault.
  var rest: BroughtItem? {
    note.map {
      BroughtItem(
        id: id, kind: .note, title: "\(name), note", site: nil, values: [("text", $0)], note: nil)
    }
  }

  var name: String {
    if !title.isEmpty { return title }
    return site.map(VaultWords.address) ?? VaultWords.kind(kind)
  }

  func given(space: Slug) -> VaultGivenItem {
    VaultGivenItem(
      kind: kind, title: title.isEmpty ? nil : String(title.prefix(200)), site: site,
      fields: fields, space: space)
  }
}

/// The list while it is open. The passwords are here and nowhere else, and they go with it.
@MainActor @Observable final class BroughtList: Identifiable {
  /// The file that they came from. It holds everything in the clear until the owner has it deleted.
  struct File: Equatable {
    enum Fate { case isThere, isGone, stays }
    let url: URL
    var fate = Fate.isThere
    var name: String { url.lastPathComponent }
    var folder: String { url.deletingLastPathComponent().lastPathComponent }
  }

  private(set) var items: [BroughtItem]
  let leftOut: Int
  /// Nil: they came from the app Passwords.
  private(set) var file: File?
  /// Choosing them in the other app was the choice, so each one is ticked.
  var ticked: Set<Int>
  private(set) var saved = 0
  private(set) var isSaving = false
  private(set) var problem: String?
  /// Those that the Mac did not take. The others went on.
  private(set) var refused: [String] = []
  /// What the Mac said of the first of them.
  private(set) var why: String?

  init(_ brought: PasswordsTransfer.Brought) {
    items = brought.logins.map(BroughtItem.init)
    leftOut = brought.leftOut
    ticked = Set(brought.logins.map(\.id))
  }

  init(_ contents: LoginsFile.Contents, from url: URL) {
    items = contents.items
    leftOut = contents.leftOut
    file = File(url: url)
    ticked = Set(contents.items.map(\.id))
  }

  /// So long the list waits for the owner.
  static let patience = Duration.seconds(600)

  /// Nothing is left to do but to look at what came of it.
  var isOver: Bool { items.isEmpty || (!refused.isEmpty && ticked.isEmpty) }
  /// The file goes only once all that was ticked is in the vault.
  var offersToDelete: Bool { isOver && saved > 0 && refused.isEmpty && file?.fate == .isThere }

  /// One after another. Each goes from the list once the Mac has it, so after a failure the rest is still there to try.
  /// One that the Mac refuses for what stands in it is named, and the rest goes on (L84a, rule 9).
  func save(space: Slug, _ add: (VaultGivenItem) async throws -> Void) async {
    guard !isSaving else { return }
    (isSaving, problem) = (true, nil)
    defer { isSaving = false }
    for item in items where ticked.contains(item.id) {
      do {
        try await add(item.given(space: space))
        if let rest = item.rest {
          guard let at = items.firstIndex(where: { $0.id == item.id }) else { return }
          items[at] = rest
          try await add(rest.given(space: space))
        }
        items.removeAll { $0.id == item.id }
        ticked.remove(item.id)
        saved += 1
      } catch DaemonError.refused(let body)
        where body.code == .invalidArgument || body.code == .tooLarge
      {
        if refused.isEmpty { why = body.message }
        refused.append(item.name)
        ticked.remove(item.id)
      } catch {
        problem = Words.problem(error)
        return
      }
      // It was closed meanwhile: what was sent is kept, and the rest is forgotten (rule 16).
      if items.isEmpty { break }
    }
    if refused.isEmpty { forget() }
  }

  func forget() { (items, ticked) = ([], []) }

  func deleteFile() async {
    guard offersToDelete, let url = file?.url else { return }
    file?.fate = await LoginsFile.delete(url) ? .isGone : .stays
  }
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
        if list.file == nil {
          try await desk.add(given) { "Keep “\($0.title)” on Always" }
        } else {
          // A whole file would ask for the face at each item that was on “Always”. These start at “Ask me” (rule 10).
          try await desk.save(given)
        }
      }
      desk.refresh()
    }
  }
}

struct BringOverView: View {
  @Bindable var list: BroughtList
  @Binding var space: Slug
  /// From so many on they can be ticked and unticked together, and only the rows on the screen are drawn.
  private static let many = 12

  var body: some View {
    VStack(alignment: .leading, spacing: Space.l) {
      CardHead(Text(verbatim: title), line: Text(verbatim: line))
      if !list.isOver {
        if list.items.count >= Self.many { tickAll }
        rows.disabled(list.isSaving)
        Picker("Space", selection: $space) {
          ForEach(VaultAddView.spaces, id: \.self) { Text(verbatim: Words.space($0)).tag($0) }
        }
        .pickerStyle(.segmented).disabled(list.isSaving)
      }
      if let refused {
        Text(verbatim: refused).font(Letters.small).foregroundStyle(Tint.danger)
          .accessibilityIdentifier("bring.refused")
      }
      if let problem = list.problem {
        Text(verbatim: problem).font(Letters.small).foregroundStyle(Tint.danger)
          .accessibilityIdentifier("bring.problem")
      }
      if let ofFile {
        Text(verbatim: ofFile).font(Letters.small)
          .foregroundStyle(list.file?.fate == .stays ? Tint.danger : Tint.text2)
          .accessibilityIdentifier("bring.file")
      }
    }
  }

  @ViewBuilder private var rows: some View {
    if list.items.count < Self.many {
      VStack(alignment: .leading, spacing: Space.ten) { ticks }
    } else {
      LazyVStack(alignment: .leading, spacing: Space.ten) { ticks }
    }
  }
  private var ticks: some View {
    ForEach(list.items) { item in
      CheckLine(words(item), isOn: tick(item.id))
        .font(Letters.second).multilineTextAlignment(.leading)
        .accessibilityIdentifier("bring.\(item.id)")
    }
  }
  private var tickAll: some View {
    let isAll = list.items.allSatisfy { list.ticked.contains($0.id) }
    return WordButton(isAll ? "Untick all" : "Tick all", .ink, id: "bring.all") {
      list.ticked = isAll ? [] : Set(list.items.map(\.id))
    }
    .disabled(list.isSaving)
  }

  private var title: String {
    if !list.isOver { return "Put these into your vault?" }
    if !list.refused.isEmpty { return "Some are not in your vault" }
    return list.saved == 0 ? "Nothing to keep here" : "They are in your vault"
  }

  private var line: String {
    if list.isSaving { return "\(list.saved) in your vault, \(list.ticked.count) to go." }
    if !list.isOver {
      let from = list.file.map { "They stand in “\($0.name)”." } ?? "They came from Passwords."
      return "\(from) What you untick is forgotten." + left
    }
    return
      (list.saved == 0
      ? "There was nothing to keep in it."
      : "Bots ask you each time until you choose something else.") + left
  }
  private var left: String {
    if list.leftOut == 0 { return "" }
    return list.file == nil
      ? " \(list.leftOut) without a password, like a passkey, cannot be kept."
      : " \(list.leftOut) cannot be kept here, like a passkey or an attached file."
  }

  private var refused: String? {
    guard let first = list.refused.first else { return nil }
    let more = list.refused.count - 1
    let names = more == 0 ? "“\(first)” was" : "“\(first)” and \(more) more were"
    return "\(names) not taken. \(list.why ?? "")"
      + (list.file == nil ? "" : " What was not taken is only in the file.")
  }

  private var ofFile: String? {
    guard list.isOver, let file = list.file else { return nil }
    let place = "“\(file.name)” in “\(file.folder)”"
    switch file.fate {
    case .isThere:
      return "\(place) still holds everything as plain text, for anybody who opens it."
        + (list.leftOut > 0 ? " What cannot be kept here is only in it." : "")
    case .isGone:
      return "The file is deleted. A copy can still be in Recently Deleted or in a backup."
    case .stays:
      return "\(place) could not be deleted. It is plain text, so delete it there yourself."
    }
  }

  private func words(_ item: BroughtItem) -> Text {
    let under = item.site ?? (item.kind == .login ? "No address" : VaultWords.kind(item.kind))
    let note = item.note == nil ? "" : ", with a note"
    return Text(verbatim: item.name)
      + Text(verbatim: "\n\(under)\(note)").foregroundStyle(Tint.text2)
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
  @State private var isDeleting = false

  var body: some View {
    VStack(spacing: Space.m) {
      if list.offersToDelete {
        Pill("Delete the file", size: .large, id: "bring.delete") {
          isDeleting = true
          Task {
            await list.deleteFile()
            isDeleting = false
          }
        }
        .disabled(isDeleting)
        WordButton("Keep it", id: "bring.keep", action: close).disabled(isDeleting)
      } else if list.isOver {
        Pill("Done", size: .large, id: "bring.done", action: close)
      } else {
        Pill("Put into the vault", size: .large, id: "bring.save", action: save)
          .disabled(list.isSaving || list.ticked.isEmpty)
      }
    }
    .frame(maxWidth: .infinity)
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

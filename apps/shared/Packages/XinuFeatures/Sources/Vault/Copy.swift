import Look
import SwiftUI
import XinuCards
import XinuCompat
import XinuProtocol
import XinuSync

/// The owner's own copy of the vault: one file that only a passphrase opens (rule 35).
public enum VaultCopy: Surface {
  public static let id = "vault.copy"
  public static func screen(_ parameters: [String: String], _ context: SurfaceContext) -> some View
  {
    CopySheet()
  }
}

private struct CopySheet: View {
  @State private var typed = Typed()
  @State private var offer = Passphrase.offer()
  @State private var made: VaultExport?
  @State private var saved: CopyView.Saved?
  @State private var isChoosing = false
  @State private var isBusy = false
  @State private var problem: String?
  @Environment(VaultDesk.self) private var desk: VaultDesk?
  @Environment(\.dismiss) private var dismiss

  var body: some View {
    FittedSheet(id: VaultCopy.id) {
      CopyView(typed: $typed, offer: offer, isMade: made != nil, saved: saved, problem: problem)
    } foot: { _ in
      foot.disabled(isBusy).padding(.top, Space.page)
    }
    // As with what is typed: whoever comes back finds other words.
    .onChange(of: desk?.leaves) { if made == nil { offer = Passphrase.offer() } }
    .fileExporter(
      isPresented: $isChoosing, document: made.map { SavedFile(data: $0.file) },
      contentType: .data, defaultFilename: name
    ) { result in
      switch result {
      case .success(let url):
        saved = CopyView.Saved(url, count: made?.count ?? 0, left: made?.left ?? [])
        made = nil
      case .failure(let error): problem = Words.problem(error)
      }
    }
  }

  private var name: String {
    let day = (desk?.now ?? .now).formatted(.iso8601.year().month().day())
    return "Vault \(day).age"
  }

  @ViewBuilder private var foot: some View {
    if saved != nil {
      Pill("Done", size: .large, id: "copy.done") { dismiss() }
    } else if made != nil {
      Pill("Choose where it goes", size: .large, id: "copy.choose") { isChoosing = true }
    } else {
      Pill(
        "Make the copy", symbol: Compat.isPhone ? "faceid" : "touchid", size: .large,
        id: "copy.make", action: make
      )
      .disabled(!CopyView.isReady(typed))
    }
  }

  private func make() {
    guard let desk, !isBusy, CopyView.isReady(typed) else { return }
    (isBusy, problem) = (true, nil)
    let words = typed[CopyView.first]
    Task {
      defer { isBusy = false }
      do {
        made = try await desk.export(with: words, reason: "Save a copy of your vault")
        typed.forget()
        offer = ""
        isChoosing = true
      } catch WorkspaceError.notSigned {} catch { problem = Words.problem(error) }
    }
  }
}

struct CopyView: View {
  struct Saved: Equatable {
    let name: String
    let folder: String
    let count: Int
    let left: [String]

    init(name: String, folder: String, count: Int, left: [String] = []) {
      (self.name, self.folder, self.count, self.left) = (name, folder, count, left)
    }
    init(_ url: URL, count: Int, left: [String]) {
      let folder = url.deletingLastPathComponent()
      // The top of "On My iPhone" has this name in the path.
      let isTop = folder.lastPathComponent == "File Provider Storage"
      self.init(
        name: url.lastPathComponent,
        folder: isTop
          ? "On My iPhone" : FileManager.default.displayName(atPath: folder.path()),
        count: count, left: left)
    }

    /// Where it was written, in one line.
    var line: String {
      "“\(name)” is in “\(folder)”, with \(count == 1 ? "1 thing" : "\(count) things") in it."
    }
  }

  static let (first, again) = ("passphrase", "the same again")
  private static let fields = [first, again].map { VaultWords.FieldRow(name: $0, isSecret: true) }

  /// Long enough, not on every list of guesses, and typed twice alike.
  static func isReady(_ typed: Typed) -> Bool {
    let words = typed[first]
    return words.count >= VaultDesk.shortestPassphrase && !Passphrase.isEasy(words)
      && words == typed[again]
  }
  /// What is still missing, once both are typed.
  static func missing(_ typed: Typed) -> String? {
    let (words, again) = (typed[first], typed[again])
    guard !words.isEmpty, again.count >= words.count else { return nil }
    if words != again { return "The two are not the same." }
    return isReady(typed)
      ? nil
      : "That is too easy to guess. Take the words above, or four or more of your own that do not belong together."
  }

  @Binding var typed: Typed
  /// Words that the app made up. Empty: none are offered any more.
  var offer = ""
  var isMade = false
  var saved: Saved?
  var problem: String?

  var body: some View {
    VStack(alignment: .leading, spacing: Space.l) {
      if let saved {
        CardHead(Text("Your copy is saved"), line: Text(verbatim: saved.line).exactly())
          .accessibilityIdentifier("copy.saved")
        if !saved.left.isEmpty {
          Text(
            verbatim:
              "Not in it, because this \(Compat.deviceWord) can’t open it: \(saved.left.formatted(.list(type: .and)))."
          )
          .exactly().font(Letters.small).foregroundStyle(Tint.danger)
        }
        note(
          "Any program that reads “age” files opens it with your words. Xinu Bot can’t delete it for you later."
        )
      } else {
        CardHead(
          Text("Save a copy of your vault"),
          line: Text(
            "One file with everything in it, locked with words that you choose. Nothing else opens it, not even your Mac."
          ))
        if let problem {
          Text(verbatim: problem).font(Letters.small).foregroundStyle(Tint.danger)
            .accessibilityIdentifier("copy.problem")
        }
        if isMade {
          note("The file is ready and locked. It is nowhere until you choose a place for it.")
        } else {
          if !offer.isEmpty { offered }
          MaskedFields(fields: Self.fields, id: "copy", typed: $typed, isKept: false)
          if let missing = Self.missing(typed) {
            Text(verbatim: missing).font(Letters.small).foregroundStyle(Tint.danger)
              .accessibilityIdentifier("copy.missing")
          }
          note(
            "Write them down before you go on: without them nobody opens the file."
          )
        }
      }
    }
  }

  /// They are typed by hand, so that they are on paper by then.
  private var offered: some View {
    VStack(alignment: .leading, spacing: Space.xs) {
      note("These words are made up for this file. Type them below, or some of your own.")
      Text(verbatim: offer).exactly().font(Letters.code)
        .fixedSize(horizontal: false, vertical: true)
        .keptOutOfPictures()
        .privacySensitive()
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(Text(verbatim: offer))
        .accessibilityIdentifier("copy.offer")
    }
  }

  private func note(_ words: LocalizedStringKey) -> some View {
    Text(words).font(Letters.small).foregroundStyle(Tint.text2)
  }
}

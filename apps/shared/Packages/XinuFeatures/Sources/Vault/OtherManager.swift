import Look
import SwiftUI
import UniformTypeIdentifiers

/// "From another password manager" (L84a, rule 8). The file panel of the system is the one way in: the app declares no such
/// file, so nobody is offered to open one with it (rule 12).
struct OtherManager: View {
  @State private var picks = false
  @State private var isReading = false
  @State private var problem: String?
  @State private var list: BroughtList?

  /// What the managers write. The one of 1Password has no type of its own on this device.
  private static let types: [UTType] =
    [.commaSeparatedText, .tabSeparatedText, .json, .plainText]
    + [UTType(filenameExtension: "1pux")].compactMap { $0 }

  var body: some View {
    OtherManagerRow(isReading: isReading, problem: problem) { picks = true }
      .fileImporter(isPresented: $picks, allowedContentTypes: Self.types) { picked in
        if case .success(let url) = picked { read(url) }
      }
      .sheet(item: $list) { its in BringOverSheet(list: its) { list = nil }.sheetLook() }
  }

  private func read(_ url: URL) {
    (isReading, problem) = (true, nil)
    Task {
      defer { isReading = false }
      do {
        list = BroughtList(try await LoginsFile.read(at: url), from: url)
      } catch {
        problem = LoginsFile.words(error)
      }
    }
  }
}

struct OtherManagerRow: View {
  let isReading: Bool
  let problem: String?
  let pick: () -> Void

  var body: some View {
    VStack(alignment: .leading, spacing: 0) {
      Button(action: pick) {
        ListRow(
          Text("From another password manager"),
          line: Text("The file that it exports, like 1Password or Bitwarden")
        ) {
          VaultFace(.form, .small)
        } end: {
          if isReading {
            ProgressView().controlSize(.small)
          } else {
            Image(systemName: "chevron.right").font(Letters.chevron).foregroundStyle(Tint.faint)
              .accessibilityHidden(true)
          }
        }
      }
      .buttonStyle(RowStyle()).disabled(isReading).accessibilityIdentifier("vault.kind.file")
      if let problem {
        Text(verbatim: problem).font(Letters.small).foregroundStyle(Tint.danger)
          .fixedSize(horizontal: false, vertical: true)
          .padding(.horizontal, Space.page).padding(.bottom, Space.m)
          .accessibilityIdentifier("vault.file.problem")
      }
    }
  }
}

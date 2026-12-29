import CoreGraphics
import Look
import SwiftUI
import XinuCards
import XinuCompat
import XinuProtocol
import XinuSync

/// Whether a scan or a paper can go into the vault as it is (R-728). It opens together with `VAULT_FILES` of the Mac.
public enum VaultFiles {
  public static let isOn = false
}

/// The file of an open item. It is drawn from memory and written nowhere, unless the owner saves a copy of it.
struct VaultFileView: View {
  let file: VaultFile
  /// Nil in a picture.
  var open: ((VaultFile) async throws -> Data)?
  @State var pages: [CGImage] = []
  @State private var data: Data?
  @State private var isSaving = false
  @State private var problem: String?

  var body: some View {
    VStack(spacing: Space.m) {
      VStack(spacing: Space.hair) {
        Text(verbatim: file.name).exactly().font(Letters.message.medium).lineLimit(2)
          .truncationMode(.middle)
        Text(verbatim: Int64(file.size).formatted(.byteCount(style: .file)))
          .font(Letters.second).foregroundStyle(Tint.text2)
      }
      .accessibilityElement(children: .combine)
      if !pages.isEmpty {
        VStack(spacing: Space.s) {
          ForEach(Array(pages.enumerated()), id: \.offset) { number, page in
            Image(decorative: page, scale: 1).resizable().scaledToFit()
              .clipShape(.rect(cornerRadius: Corner.tileSmall))
              .keptOutOfPictures()
              .accessibilityElement(children: .ignore)
              .accessibilityLabel(Text(verbatim: Self.said(number, of: pages.count)))
          }
        }
        .privacySensitive()
      }
      if let problem {
        Text(verbatim: problem).font(Letters.small).foregroundStyle(Tint.danger)
          .fixedSize(horizontal: false, vertical: true)
          .accessibilityIdentifier("show.file.problem")
      } else if data == nil, open != nil {
        ProgressView().accessibilityLabel("Opening the file")
      } else {
        WordButton("Save a copy", .ink, id: "show.file.save") { isSaving = true }
      }
      Text("A copy that you save is an ordinary file, outside your vault.")
        .font(Letters.small).foregroundStyle(Tint.text2)
        .fixedSize(horizontal: false, vertical: true)
    }
    .frame(maxWidth: .infinity)
    .accessibilityIdentifier("show.file")
    .task(id: file) { await bring() }
    .onDisappear { (data, pages) = (nil, []) }
    .fileExporter(
      isPresented: $isSaving, document: data.map { SavedFile(data: $0) }, contentType: .data,
      defaultFilename: file.name
    ) { result in
      if case .failure(let error) = result { problem = Words.problem(error) }
    }
  }

  static func said(_ number: Int, of count: Int) -> String {
    count == 1 ? "The file, as a picture" : "Page \(number + 1) of \(count), as a picture"
  }

  private func bring() async {
    guard let open else { return }
    do {
      let its = try await open(file)
      // What cannot be drawn, like a workbook, can still be saved.
      let drawn = (try? await PhotoReader.pictures(of: its)) ?? []
      guard !Task.isCancelled else { return }
      (data, pages) = (its, drawn)
    } catch { if !Task.isCancelled { problem = Words.problem(error) } }
  }
}

/// Opens one item from a line in a talk: what it is, then the owner's face, then its values in the same sheet.
public enum VaultItemSheet: Surface {
  public static let id = "vault.item"

  static func route(_ item: ItemId) -> SurfaceRoute {
    SurfaceRoute(surface: id, parameters: ["item": item])
  }

  public static func screen(_ parameters: [String: String], _ context: SurfaceContext) -> some View
  {
    ItemSheet(id: parameters["item"] ?? "")
  }
}

private struct ItemSheet: View {
  let id: ItemId
  @State private var isOpening = false
  @State private var problem: String?
  @AppStorage(ShowTime.key) private var seconds = VaultDesk.usualTime
  @Environment(VaultDesk.self) private var desk: VaultDesk?
  @Environment(\.dismiss) private var dismiss

  var body: some View {
    let item = desk?.item(id)
    FittedSheet(id: VaultItemSheet.id) {
      if let desk, let shown = desk.shown, shown.id == id, shown.isInPlace {
        TimelineView(.periodic(from: .now, by: 1)) { _ in
          ShownValues(shown: shown, item: item, now: desk.now) { try await desk.data(of: $0) }
        }
      } else {
        ItemSheetView(item: item, isRead: desk?.content.isRead == true, problem: problem)
      }
    } foot: { _ in
      Group {
        if desk?.shown?.id == id {
          Pill("Hide", .pale, size: .large, id: "item.hide") { dismiss() }
        } else if let item {
          Pill(
            "Show", symbol: Compat.isPhone ? "faceid" : "touchid", size: .large, id: "item.show"
          ) { show(item) }
          .disabled(isOpening)
        } else {
          Pill("Done", size: .large, id: "item.done") { dismiss() }
        }
      }
      .padding(.top, Space.page)
    }
    .task { desk?.refresh() }
    .onChange(of: desk?.leaves) { dismiss() }
    .onDisappear { if desk?.shown?.isInPlace == true { desk?.hide() } }
  }

  private func show(_ item: VaultItem) {
    guard let desk, !isOpening else { return }
    (isOpening, problem) = (true, nil)
    Task {
      defer { isOpening = false }
      do {
        try await desk.show(item, for: ShowTime.seconds(seconds, for: item), inPlace: true)
      } catch WorkspaceError.notSigned {} catch { problem = Words.problem(error) }
    }
  }
}

/// The sheet before the item is open.
struct ItemSheetView: View {
  /// Nil: this device does not see it, or it is gone.
  let item: VaultItem?
  let isRead: Bool
  var problem: String?

  var body: some View {
    VStack(alignment: .leading, spacing: Space.l) {
      CardHead(Text(verbatim: title), line: Text(verbatim: line))
      if let problem {
        Text(verbatim: problem).font(Letters.small).foregroundStyle(Tint.danger)
          .fixedSize(horizontal: false, vertical: true)
          .accessibilityIdentifier("item.problem")
      }
    }
  }

  private var title: String {
    if let item { return item.title }
    return isRead ? "This is not in the vault here" : "Looking in your vault"
  }

  private var line: String {
    if let item { return "\(VaultWords.hint(item)). Only you see what is in it." }
    return isRead
      ? "It was removed, or only another of your devices can show it."
      : "It takes a moment."
  }
}

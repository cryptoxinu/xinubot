import QuickLook
import SwiftUI
import UniformTypeIdentifiers
import XinuCards
import XinuProtocol

public enum FileModule: CardModule {
  public static let kind = CardKind.file

  public static func model(_ card: CardRecord) throws -> FileCard {
    guard case .file(let body) = card.body else { throw WrongBody() }
    return body
  }

  public static func actions(_ model: FileCard, _ status: CardStatus) -> [CardAction] { [] }

  public static func row(_ model: FileCard, _ context: CardContext) -> some View {
    VStack(alignment: .leading, spacing: Space.m) {
      FileRow(file: ShownFile(model), stage: context.stage)
      if let preview = model.preview, !preview.isEmpty {
        Text(MarkedText.attributed(preview)).font(.footnote.monospaced())
          .foregroundStyle(Tint.quiet).lineLimit(6)
      }
    }
  }

  public static func detail(_ model: FileCard, _ context: CardContext) -> some View {
    row(model, context)
  }
}

/// A file that a card, a message or a signing sheet names.
struct ShownFile: Sendable, Equatable {
  let name: String
  let blob: Sha256
  var size: Int?

  init(name: String, blob: Sha256, size: Int? = nil) {
    // A name is shown and becomes a file name, so it can hold no path.
    let last = name.split(whereSeparator: { "/\\:\0".contains($0) }).last.map(String.init) ?? ""
    self.name = last.isEmpty || last.hasPrefix(".") ? "File" : last
    self.blob = blob
    self.size = size
  }

  init(_ card: FileCard) { self.init(name: card.name, blob: card.blob) }
  init(_ block: AttachmentBlock) { self.init(name: block.name, blob: block.blob, size: block.size) }
  init(_ signed: SignedAttachment) { self.init(name: signed.name, blob: signed.sha256) }

  private var type: UTType? { UTType(filenameExtension: (name as NSString).pathExtension) }

  var kindWords: String { type?.localizedDescription ?? "File" }

  var symbol: String {
    guard let type else { return "doc" }
    if type.conforms(to: .image) { return "photo" }
    if type.conforms(to: .movie) { return "film" }
    if type.conforms(to: .audio) { return "waveform" }
    if type.conforms(to: .spreadsheet) || type.conforms(to: .commaSeparatedText) {
      return "tablecells"
    }
    if type.conforms(to: .archive) { return "doc.zipper" }
    return "doc.text"
  }

  /// What the system viewer may open. It runs nothing and loads nothing from the network, so a page or a script shows
  /// as its name only.
  var canBeViewed: Bool {
    guard let type else { return false }
    let kept: [UTType] = [
      .image, .pdf, .plainText, .commaSeparatedText, .audio, .movie, .spreadsheet, .presentation,
      .rtf,
    ]
    let refused: [UTType] = [.html, .svg, .script, .sourceCode, .webArchive]
    return kept.contains { type.conforms(to: $0) } && !refused.contains { type.conforms(to: $0) }
  }
}

struct FileRow: View {
  let file: ShownFile
  let stage: Stage
  @State private var viewed: URL?
  @State private var saved: SavedFile?
  @State private var isLoading = false
  @State private var size: Int?

  var body: some View {
    HStack(spacing: Space.m) {
      Image(systemName: file.symbol).font(.title2).foregroundStyle(Tint.accent)
        .accessibilityHidden(true)
      VStack(alignment: .leading, spacing: Space.hair) {
        Text(MarkedText.attributed(file.name)).font(.subheadline.weight(.semibold))
          .lineLimit(2).truncationMode(.middle)
        Text(facts).font(.caption).foregroundStyle(Tint.quiet)
      }
      .accessibilityElement(children: .combine)
      Spacer(minLength: 0)
      if isLoading {
        ProgressView().frame(minWidth: Size.touch, minHeight: Size.touch)
      } else {
        Menu {
          if file.canBeViewed {
            Button("Open", systemImage: "eye") {
              load { viewed = try ViewerCopy.make($0, named: file.name) }
            }
          }
          Button("Save", systemImage: "square.and.arrow.down") {
            load { saved = SavedFile(data: $0) }
          }
        } label: {
          Label("Open or save", systemImage: "ellipsis.circle").labelStyle(.iconOnly)
            .frame(minWidth: Size.touch, minHeight: Size.touch)
        }
        .accessibilityIdentifier("file.menu")
      }
    }
    .quickLookPreview($viewed)
    .onChange(of: viewed) { old, new in
      // The copy for the viewer goes when the viewer closes.
      if let old, new == nil {
        ViewerCopy.remove(old)
      }
    }
    .fileExporter(
      isPresented: Binding(get: { saved != nil }, set: { if !$0 { saved = nil } }),
      document: saved, contentType: .data, defaultFilename: file.name
    ) { _ in saved = nil }
  }

  private var facts: String {
    [file.kindWords, (size ?? file.size).map { Int64($0).formatted(.byteCount(style: .file)) }]
      .compactMap(\.self).joined(separator: " · ")
  }

  private func load(_ use: @escaping (Data) throws -> Void) {
    isLoading = true
    Task {
      defer { isLoading = false }
      do {
        let data = try await stage.host.blob(file.blob)
        size = data.count
        try use(data)
      } catch { stage.problem = Words.problem(error) }
    }
  }
}

/// The viewer of the system opens files only, so it gets a copy outside the sealed store for as long as it is open.
enum ViewerCopy {
  static let folder = FileManager.default.temporaryDirectory
    .appending(path: "viewer", directoryHint: .isDirectory)

  static func make(_ data: Data, named name: String) throws -> URL {
    let place = folder.appending(path: UUID().uuidString, directoryHint: .isDirectory)
    try FileManager.default.createDirectory(at: place, withIntermediateDirectories: true)
    let url = place.appending(path: name)
    try data.write(to: url, options: .completeFileProtection)
    return url
  }

  static func remove(_ copy: URL) {
    try? FileManager.default.removeItem(at: copy.deletingLastPathComponent())
  }

  /// For the start of the app: the last one may have ended while the viewer was open.
  static func removeAll() { try? FileManager.default.removeItem(at: folder) }
}

struct SavedFile: FileDocument {
  static let readableContentTypes: [UTType] = [.data]
  let data: Data

  init(data: Data) { self.data = data }
  init(configuration: ReadConfiguration) throws {
    data = configuration.file.regularFileContents ?? Data()
  }
  func fileWrapper(configuration: WriteConfiguration) throws -> FileWrapper {
    FileWrapper(regularFileWithContents: data)
  }
}

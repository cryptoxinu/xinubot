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
        Text(MarkedText.attributed(preview)).font(Letters.codeSmall)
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
  /// The name as it was given, for a sheet that the owner signs.
  let fullName: String
  let blob: Sha256
  var size: Int?
  /// The owner signs it: nothing of its name is cut, and a missing size is said.
  var isSigned = false
  /// It was damaged on the host and no backup had a good copy. A good one that turns up takes the mark away.
  var isLost = false

  init(name: String, blob: Sha256, size: Int? = nil) {
    fullName = name
    // A name is shown and becomes a file name, so it can hold no path.
    let last = name.split(whereSeparator: { "/\\:\0".contains($0) }).last.map(String.init) ?? ""
    self.name = last.isEmpty || last.hasPrefix(".") ? "File" : last
    self.blob = blob
    self.size = size
  }

  init(_ card: FileCard) {
    self.init(name: card.name, blob: card.blob)
    isLost = card.lost == true
  }
  init(_ block: AttachmentBlock) {
    self.init(name: block.name, blob: block.blob, size: block.size)
    isLost = block.lost == true
  }
  /// Only what is signed is shown. What a download holds is no word about what the owner agrees to.
  init(_ signed: SignedAttachment) {
    self.init(name: signed.name, blob: signed.sha256, size: signed.size)
    isSigned = true
  }

  private var type: UTType? { UTType(filenameExtension: (name as NSString).pathExtension) }

  var kindWords: String { type?.localizedDescription ?? "File" }

  /// Its kind and size, in one line.
  var facts: String {
    if isLost { return "This file was lost" }
    let size = size.map { Int64($0).formatted(.byteCount(style: .file)) }
    return [kindWords, size ?? (isSigned ? "Size unknown" : nil)].compactMap(\.self)
      .joined(separator: " · ")
  }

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

  var body: some View {
    HStack(spacing: Space.m) {
      Image(systemName: file.symbol).font(Letters.fileSymbol).foregroundStyle(Tint.accent)
        .accessibilityHidden(true)
      VStack(alignment: .leading, spacing: Space.hair) {
        Text(MarkedText.attributed(file.isSigned ? file.fullName : file.name)).font(Letters.name)
          .lineLimit(file.isSigned ? nil : 2).truncationMode(.middle)
          .fixedSize(horizontal: false, vertical: file.isSigned)
        Text(file.facts).font(Letters.label).foregroundStyle(Tint.quiet)
      }
      .accessibilityElement(children: .combine)
      Spacer(minLength: 0)
      if file.isLost {
        EmptyView()
      } else if isLoading {
        ProgressView().frame(minWidth: Size.touch, minHeight: Size.touch)
      } else {
        Menu {
          if file.canBeViewed {
            Button("Open", systemImage: "eye") {
              load { viewed = try await stage.host.viewerCopy($0, named: file.name) }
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
        try? FileManager.default.removeItem(at: old.deletingLastPathComponent())
      }
    }
    .fileExporter(
      isPresented: Binding(get: { saved != nil }, set: { if !$0 { saved = nil } }),
      document: saved, contentType: .data, defaultFilename: file.name
    ) { _ in saved = nil }
  }

  private func load(_ use: @escaping (Data) async throws -> Void) {
    isLoading = true
    Task {
      defer { isLoading = false }
      do {
        try await use(try await stage.host.blob(file.blob))
      } catch { stage.problem = Words.problem(error) }
    }
  }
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

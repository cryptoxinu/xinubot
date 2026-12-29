import Look
import QuickLook
import SwiftUI
import UniformTypeIdentifiers
import XinuCards
import XinuProtocol
import XinuSync

public enum FileModule: CardModule {
  public static let kind = CardKind.file

  public static func model(_ card: CardRecord) throws -> FileCard {
    guard case .file(let body) = card.body else { throw WrongBody() }
    return body
  }

  public static func actions(_ model: FileCard, _ status: CardStatus) -> [CardAction] { [] }

  /// It draws its own shape, for a first page stands on another ground than a row alone.
  public static let look = CardLook.bare

  @ViewBuilder
  public static func row(_ model: FileCard, _ context: CardContext) -> some View {
    let file = ShownFile(model)
    if file.isPicture {
      PictureStrip(files: [file], stage: context.stage)
    } else {
      FileView(file: file, stage: context.stage)
    }
  }

  public static func detail(_ model: FileCard, _ context: CardContext) -> some View {
    row(model, context)
  }
}

/// A document in a talk: its first page with the file below it, or the file alone.
struct FileView: View {
  let file: ShownFile
  let stage: Stage
  /// A picture is shown as itself by who holds this view, so its page is not drawn too.
  var hasPage = true
  @State private var drawn = DrawnFile()
  @Environment(\.displayScale) private var displayScale

  var body: some View {
    let file = drawn.size(of: file).map(file.waiting) ?? file
    Group {
      if let page = drawn.image(of: file) {
        PagePreview(page: page) { FileRow(file: file, stage: stage) }
      } else {
        FileRow(file: file, stage: stage).card
      }
    }
    .dragsOut(file, from: stage)
    .draws(file, from: stage, into: $drawn) {
      hasPage ? try await FirstPage.draw(file, stage: stage, scale: displayScale) : nil
    }
  }
}

/// A file that a card, a message or a signing sheet names.
struct ShownFile: Sendable, Equatable {
  let name: String
  /// The name as it was given, for a sheet that the owner signs.
  let fullName: String
  let blob: Sha256
  var size: Int?
  /// What the bot says about it: "3 pages".
  var note: String?
  /// The owner signs it: nothing of its name is cut, and a missing size is said.
  var isSigned = false
  /// It was damaged on the host and no backup had a good copy. A good one that turns up takes the mark away.
  var isLost = false
  /// The place that the owner means in it.
  var point: PicturePoint?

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
    // What code says of it, that it is only a draft, comes before what the bot says.
    note = card.note ?? card.preview
    isLost = card.lost == true
  }
  init(_ block: AttachmentBlock) {
    self.init(name: block.name, blob: block.blob, size: block.size)
    isLost = block.lost == true
    point = block.point
  }
  /// Only what is signed is shown. What a download holds is no word about what the owner agrees to.
  init(_ signed: SignedAttachment) {
    self.init(name: signed.name, blob: signed.sha256, size: signed.size)
    isSigned = true
  }

  /// Too large to be loaded unasked. Its size says why there is no page, and what a tap costs.
  func waiting(_ size: Int) -> Self {
    var file = self
    (file.size, file.note) = (size, nil)
    return file
  }

  private var type: UTType? { UTType(filenameExtension: (name as NSString).pathExtension) }

  var kindWords: String {
    guard let type else { return "File" }
    if type.conforms(to: .pdf) { return "PDF" }
    if type.conforms(to: .image) { return "Picture" }
    if type.conforms(to: .spreadsheet) || type.conforms(to: .commaSeparatedText) {
      return "Spreadsheet"
    }
    return type.localizedDescription ?? "File"
  }

  /// Its kind, and what the bot says about it or how large it is, in one line. What is signed says its size and no word
  /// of a bot.
  var facts: String {
    if isLost { return "This file was lost" }
    let bytes = size.map { Int64($0).formatted(.byteCount(style: .file)) }
    let more = isSigned ? bytes ?? "Size unknown" : note ?? bytes
    return [kindWords, more].compactMap(\.self).joined(separator: " · ")
  }

  /// The ending of a file that the system can show stands on its tile already. What is signed is read as it was given.
  var title: String {
    if isSigned { return fullName }
    return canBeViewed ? (name as NSString).deletingPathExtension : name
  }

  var isPicture: Bool { type?.conforms(to: .image) == true && canBeViewed && !isLost }

  /// Its first page says more than its name.
  var hasPages: Bool {
    guard let type, canBeViewed, !isLost else { return false }
    return [UTType.pdf, .presentation, .rtf, .image].contains { type.conforms(to: $0) }
      || ["doc", "docx", "pages"].contains(type.preferredFilenameExtension)
  }

  /// What the system viewer may open. It runs nothing and loads nothing from the network, so a page or a script shows
  /// as its name only.
  var canBeViewed: Bool {
    guard let type, !isLost else { return false }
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
  var inLibrary = false
  @Environment(\.dynamicTypeSize) private var textSize
  @State private var viewed: URL?
  @State private var saved: SavedFile?
  @State private var isLoading = false

  var card: some View {
    padding(Space.card).frame(maxWidth: .infinity, alignment: .leading).ground(.card)
  }

  @ViewBuilder private func layout(@ViewBuilder actions: () -> some View) -> some View {
    let stacked = inLibrary && textSize.isAccessibilitySize
    let words = FileWords(
      MarkedText.attributed(file.title), name: stacked ? nil : file.name,
      line: MarkedText.attributed(file.facts), isWhole: inLibrary || file.isSigned)
    if stacked {
      VStack(alignment: .leading, spacing: Space.s) {
        HStack(spacing: Space.m) {
          FileTile(name: file.name, mime: "")
          Spacer()
          actions()
        }
        words
      }
    } else {
      HStack(spacing: Space.m) {
        words
        actions()
      }
    }
  }

  var body: some View {
    layout {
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
          ShareLink(
            item: SharedFile(file, from: stage), preview: SharePreview(file.name))
        } label: {
          Label("Open or save", systemImage: "ellipsis").labelStyle(.iconOnly)
            .foregroundStyle(Tint.text2)
            .frame(minWidth: Size.touch, minHeight: Size.touch).contentShape(.rect)
        }
        .buttonStyle(.plain)
        .padding(.vertical, -Space.s).padding(.trailing, -Space.s)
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

import Look
import QuickLook
import SwiftUI
import XinuCards
import XinuCompat
import XinuProtocol
import XinuSync

/// The pictures of one message: one as large as the talk allows, several beside each other. A tap opens the viewer of
/// the system over all of them, where they are swiped and made larger. What the bot says of one stands below.
struct PictureStrip: View {
  let files: [ShownFile]
  let stage: Stage
  var isOwners = false
  /// The message of the owner that has them, once the Mac has it.
  var message: MessageId?
  @State private var viewer = PictureViewer()

  var body: some View {
    VStack(alignment: isOwners ? .trailing : .leading, spacing: Space.xs) {
      if files.count == 1 {
        picture(0, height: Size.picture).id(files[0].blob)
      } else {
        // As wide as the pictures are, so that a few of them stand on the side of who sent them.
        ViewThatFits(in: .horizontal) {
          HStack(spacing: Space.xs) { row }
          ScrollView(.horizontal) { LazyHStack(spacing: Space.xs) { row } }
            .scrollIndicators(.hidden)
            .defaultScrollAnchor(isOwners ? .trailing : .leading)
            .clipped(to: .bubble)
        }
        .frame(height: Size.strip)
        .accessibilityElement(children: .contain)
        .accessibilityLabel(Text("\(files.count) pictures"))
      }
      ForEach(Self.lines(files), id: \.self) { line in
        Text(MarkedText.attributed(line)).font(Letters.note).foregroundStyle(Tint.text2)
          .lineLimit(2).accessibilityIdentifier("picture.line")
      }
    }
    .quickLookPreview($viewer.opened, in: viewer.copies)
    .onChange(of: viewer.opened) { _, new in if new == nil { viewer.close() } }
    .accessibilityIdentifier("pictures")
  }

  private var row: some View {
    ForEach(Self.tiles(files)) { picture($0.index, height: Size.strip) }
  }

  /// "Made by GPT Image 2.6 Flare · $0.04": each once, in the order of the pictures.
  static func lines(_ files: [ShownFile]) -> [String] {
    files.compactMap(\.note).reduce(into: []) { if !$1.isEmpty, !$0.contains($1) { $0.append($1) } }
  }

  /// A tile keeps what it has drawn, so it belongs to its picture and not to a place in the row: one before it can go.
  struct Tile: Identifiable, Equatable {
    struct ID: Hashable {
      let blob: Sha256
      /// The same picture can be there more than once.
      let turn: Int
    }
    let id: ID
    let index: Int
  }

  static func tiles(_ files: [ShownFile]) -> [Tile] {
    var turns: [Sha256: Int] = [:]
    return files.enumerated().map { index, file in
      defer { turns[file.blob, default: 0] += 1 }
      return Tile(id: .init(blob: file.blob, turn: turns[file.blob, default: 0]), index: index)
    }
  }

  private func picture(_ index: Int, height: CGFloat) -> some View {
    var file = files[index]
    file.note = nil
    return PictureView(
      file: file, stage: stage, message: message, height: height,
      isAlone: files.count == 1,
      isOpening: viewer.opening == index
    ) {
      Task {
        do { try await viewer.open(index, of: files, from: stage.host) } catch {
          stage.problem = Words.problem(error)
        }
      }
    }
  }
}

/// One picture in a talk. What cannot be drawn, or is too large for a talk, is a file with its name (rules 12 and 13).
private struct PictureView: View {
  let file: ShownFile
  let stage: Stage
  let message: MessageId?
  let height: CGFloat
  let isAlone: Bool
  let isOpening: Bool
  let open: () -> Void
  @State private var image: Image?
  @State private var shape: CGFloat = 1
  @State private var isFile = false
  @State private var tooLarge: Int?

  var body: some View {
    Group {
      if let image {
        Button(action: open) {
          drawn(image)
            .clipped(to: isAlone ? .bubble : .tile)
            .contentShape(.rect)
            .overlay { if isOpening { ProgressView().tint(Tint.onCamera) } }
        }
        .buttonStyle(.plain)
        .modifier(PictureActions(file: file, stage: stage, message: message))
        .accessibilityLabel(Text("Picture: \(file.name)"))
        .accessibilityValue(file.point == nil ? Text(verbatim: "") : Text("A place is marked"))
        .accessibilityHint("Opens it")
        .accessibilityIdentifier("picture")
      } else if isFile {
        FileView(file: tooLarge.map(file.waiting) ?? file, stage: stage, hasPage: false)
          .frame(maxWidth: isAlone ? nil : Size.pictureWidth, maxHeight: isAlone ? nil : height)
      } else {
        Tint.fillSoft.frame(width: isAlone ? Size.pictureWidth : height, height: height)
          .clipped(to: isAlone ? .bubble : .tile)
          .accessibilityLabel(Text("Picture: \(file.name)"))
          .accessibilityValue("Loading")
      }
    }
    // It comes only over a verified link, so it is asked for again when there is one.
    .task(id: "\(file.blob) \(stage.host.link.isLive)") { await load() }
  }

  /// Alone it is no higher than a talk allows and no wider than its side. In a row all have one height, and a very wide
  /// one is cut.
  @ViewBuilder private func drawn(_ image: Image) -> some View {
    if isAlone {
      image.resizable().scaledToFit()
        .overlay { if let point = file.point { MarkedPlace(point: point) } }
        .frame(maxHeight: height)
    } else {
      Color.clear
        .frame(width: height * min(max(shape, Self.narrowest), Self.widest), height: height)
        .overlay { image.resizable().scaledToFill() }
    }
  }

  private static let narrowest: CGFloat = 0.6
  private static let widest: CGFloat = 1.6

  private func load() async {
    guard image == nil, !isFile else { return }
    do {
      let data = try await stage.host.unaskedBlob(file.blob)
      let longest = Int(isAlone ? Size.column : Size.strip) * 3
      guard let picture = await Compat.talkPicture(data, longest: longest) else {
        isFile = true
        return
      }
      shape = CGFloat(picture.facts.width) / CGFloat(picture.facts.height)
      image = picture.image
    } catch let error as AnswerTooLarge {
      (tooLarge, isFile) = (error.size, true)
    } catch {
      // Without a connection the place stays as it is, and the file is named by its row when there is one again.
      if stage.host.link.isLive { isFile = true }
    }
  }
}

/// What can be done with a picture: a long press on the phone, a click with the other button on a Mac, where it is
/// dragged to the Finder too.
private struct PictureActions: ViewModifier {
  let file: ShownFile
  let stage: Stage
  let message: MessageId?
  @State private var saved: SavedFile?

  func body(content: Content) -> some View {
    let shared = SharedFile(file, from: stage)
    content
      .draggable(shared)
      .contextMenu {
        if Compat.hasPhotos {
          Button("Save to Photos", systemImage: "square.and.arrow.down") {
            use {
              if try await !Compat.saveToPhotos($0) {
                stage.problem = "Xinu Bot may not add to your photos. Settings can change that."
              }
            }
          }
        }
        Button("Save as a file", systemImage: "folder") { use { saved = SavedFile(data: $0) } }
        Button("Copy", systemImage: "doc.on.doc") { use { Compat.copy(picture: $0) } }
        ShareLink(item: shared, preview: SharePreview(file.name))
        if VaultScan.isOn, let message {
          Divider()
          Button("Put into the vault", systemImage: "lock") {
            stage.surface = VaultPhoto.route(file.blob, in: message)
          }
          .accessibilityIdentifier("picture.vault")
        }
      }
      .fileExporter(
        isPresented: Binding(get: { saved != nil }, set: { if !$0 { saved = nil } }),
        document: saved, contentType: .data, defaultFilename: file.name
      ) { _ in saved = nil }
  }

  private func use(_ act: @escaping (Data) async throws -> Void) {
    Task {
      do { try await act(try await stage.host.blob(file.blob)) } catch {
        stage.problem = Words.problem(error)
      }
    }
  }
}

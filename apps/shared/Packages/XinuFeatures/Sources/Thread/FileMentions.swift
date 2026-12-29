import Look
import SwiftUI
import UniformTypeIdentifiers
import XinuCards
import XinuCompat
import XinuProtocol
import XinuSync

/// A choice carries a reference until it is picked. The attachment pipeline then owns the bytes,
/// just as for a document picked in Files. No part of a filename becomes an instruction.
enum MentionedFile: Sendable {
  case saved(LibraryFile)
  case shared(FolderMatch)

  var time: Millis {
    switch self {
    case .saved(let file): file.createdAt
    case .shared(let file): file.modifiedAt
    }
  }

  var name: String {
    switch self {
    case .saved(let file): file.name
    case .shared(let file): (file.file as NSString).lastPathComponent
    }
  }

  func source(thread: ThreadId) -> String {
    switch self {
    case .saved(let file):
      return file.threadId == thread ? "This talk" : Words.space(file.space) + " · " + file.bot
    case .shared(let file):
      let parent = (file.file as NSString).deletingLastPathComponent
      return parent.isEmpty ? file.label : file.label + "/" + parent
    }
  }

  @MainActor func item(in space: Slug, workspace: Workspace) -> PickedItem {
    PickedItem {
      var data = Data()
      let type: UTType
      let ext = (name as NSString).pathExtension
      switch self {
      case .saved(let file):
        guard file.space == space, file.size <= Workspace.largestFile else {
          throw PickedItem.Unreadable()
        }
        data = try await workspace.blob(file.blob)
        guard data.count == file.size else { throw PickedItem.Unreadable() }
        type = UTType(mimeType: file.mediaType) ?? UTType(filenameExtension: ext) ?? .data
      case .shared(let file):
        guard file.size <= Workspace.largestFile else { throw WorkspaceError.tooLarge }
        repeat {
          try Task.checkCancellation()
          let page: FolderFilesPage = try await workspace.load(
            ReadPath.path(
              "/folders",
              [
                "space": space, "folderId": file.folderId, "file": file.file,
                "version": file.version, "offset": String(data.count),
              ]))
          guard let chunk = page.chunk, let next = Data(base64Encoded: chunk),
            next.count <= file.size - data.count, !next.isEmpty || file.size == 0
          else { throw PickedItem.Unreadable() }
          data.append(next)
        } while data.count < file.size
        type = UTType(filenameExtension: ext) ?? .data
      }
      return PickedFile(data: data, name: name, type: type)
    }
  }
}

struct FileMentions: View {
  let workspace: Workspace
  let thread: ThreadId
  let space: Slug
  let query: String
  let choose: (MentionedFile) -> Void
  @State private var matches: [MentionedFile] = []
  @State private var note: String?

  var body: some View {
    VStack(alignment: .leading, spacing: Space.xs) {
      if !matches.isEmpty {
        ScrollView(.horizontal) {
          HStack(spacing: Space.s) {
            ForEach(matches.indices, id: \.self) { index in
              let match = matches[index]
              let source = match.source(thread: thread)
              Pill(.pale, size: .small, id: "composer.file.\(index)") {
                choose(match)
              } words: {
                HStack(spacing: Space.xs) {
                  Image(systemName: "doc").accessibilityHidden(true)
                  Text(verbatim: match.name).exactly()
                  Text(verbatim: source).foregroundStyle(Tint.text2)
                  if !Compat.isPhone { Text(verbatim: "⌥⌘\(index + 1)") }
                }
              }
              .keyboardShortcut(
                KeyEquivalent(Character(String(index + 1))), modifiers: [.option, .command]
              )
              .accessibilityLabel(Text("Attach \(match.name) from \(source)"))
            }
          }
        }.scrollIndicators(.hidden).scrollClipDisabled().overWords()
      }
      if let note { Text(verbatim: note).font(Letters.small).foregroundStyle(Tint.text2) }
    }.task { await find() }
  }

  private func find() async {
    guard (try? await Task.sleep(for: .milliseconds(160))) != nil else { return }
    let words = query.isEmpty ? nil : query
    let saved: LibraryFilesPage? = try? await workspace.load(
      ReadPath.path("/library/files", ["space": space, "q": words]))
    guard !Task.isCancelled else { return }
    let here = (saved?.files ?? []).filter { $0.space == space }.map(MentionedFile.saved)
    matches = Array(here.prefix(9))
    let shared: FolderFilesPage? = try? await workspace.load(
      ReadPath.path("/folders", ["space": space, "q": words]))
    guard !Task.isCancelled else { return }
    let all = here + (shared?.files ?? []).map(MentionedFile.shared)
    matches = Array(all.sorted { $0.time > $1.time }.prefix(9))
    if saved == nil || shared == nil { note = "Some files could not be reached." }
  }
}

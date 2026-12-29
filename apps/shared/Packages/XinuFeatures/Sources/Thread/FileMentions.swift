import CryptoKit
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

  var details: String {
    let count: Int
    switch self {
    case .saved(let file): count = file.size
    case .shared(let file): count = file.size
    }
    let when = Date(millis: time).formatted(date: .abbreviated, time: .standard)
    return "\(when) · \(count.formatted()) bytes"
  }

  static func page(_ files: [MentionedFile], _ page: Int) -> [MentionedFile] {
    Array(files.dropFirst(page * 9).prefix(9))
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

  @MainActor private static func read(_ file: FolderMatch, in space: Slug, workspace: Workspace)
    async throws -> Data
  {
    attempt: for _ in 0..<2 {
      var data = Data()
      var digest: String?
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
        if let current = page.sha256 {
          if let digest, digest != current { continue attempt }
          digest = current
        }
        data.append(next)
      } while data.count < file.size
      let actual = SHA256.hash(data: data).map { String(format: "%02x", $0) }.joined()
      if digest == actual { return data }
    }
    throw PickedItem.Unreadable()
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
        data = try await Self.read(file, in: space, workspace: workspace)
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
  @State private var page = 0
  @State private var note: String?

  var body: some View {
    VStack(alignment: .leading, spacing: Space.xs) {
      if !matches.isEmpty {
        ScrollView(.horizontal) {
          HStack(spacing: Space.s) {
            if page > 0 {
              Pill("Previous", .pale, size: .small, id: "composer.previous") { page -= 1 }
                .keyboardShortcut(.leftArrow, modifiers: [.option, .command])
            }
            let visible = MentionedFile.page(matches, page)
            ForEach(visible.indices, id: \.self) { index in
              let match = visible[index]
              let source = match.source(thread: thread)
              Pill(.pale, size: .small, id: "composer.file.\(index)") {
                choose(match)
              } words: {
                HStack(spacing: Space.xs) {
                  Image(systemName: "doc").accessibilityHidden(true)
                  VStack(alignment: .leading) {
                    Text(verbatim: match.name).exactly()
                    Text(verbatim: match.details).font(Letters.small).foregroundStyle(Tint.text2)
                  }
                  Text(verbatim: source).foregroundStyle(Tint.text2)
                  if !Compat.isPhone { Text(verbatim: "⌥⌘\(index + 1)") }
                }
              }
              .keyboardShortcut(
                KeyEquivalent(Character(String(index + 1))), modifiers: [.option, .command]
              )
              .accessibilityLabel(Text("Attach \(match.name) from \(source), \(match.details)"))
            }
            if matches.count > (page + 1) * 9 {
              Pill("More files", .pale, size: .small, id: "composer.more") { page += 1 }
                .keyboardShortcut(.rightArrow, modifiers: [.option, .command])
            }
          }
        }.id(page).scrollIndicators(.hidden).scrollClipDisabled().overWords()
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
    matches = here
    let shared: FolderFilesPage? = try? await workspace.load(
      ReadPath.path("/folders", ["space": space, "q": words]))
    guard !Task.isCancelled else { return }
    let all = here + (shared?.files ?? []).map(MentionedFile.shared)
    matches = all.sorted { $0.time > $1.time }
    if saved == nil || shared == nil { note = "Some files could not be reached." }
  }
}

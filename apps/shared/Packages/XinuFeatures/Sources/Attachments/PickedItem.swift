import Foundation
import PhotosUI
import SwiftUI
import UniformTypeIdentifiers
import XinuSync

/// The bytes of something the owner picked, before anything is made of them.
public struct PickedFile: Sendable {
  public let data: Data
  public let name: String
  public let type: UTType
  /// The still of a live photo. Its moving part is not taken along.
  public let isLive: Bool
  /// It came from the photos or the camera, so it has to be a picture that can be read.
  public let isPhoto: Bool

  public init(
    data: Data, name: String, type: UTType, isLive: Bool = false, isPhoto: Bool = false
  ) {
    self.data = data
    self.name = name
    self.type = type
    self.isLive = isLive
    self.isPhoto = isPhoto
  }

  /// A file that some part of the system lends for a moment. One that is too large is not read at all.
  init(at url: URL, name: String? = nil, isLive: Bool = false, isPhoto: Bool = false) throws {
    let isOpen = url.startAccessingSecurityScopedResource()
    defer { if isOpen { url.stopAccessingSecurityScopedResource() } }
    let about = try url.resourceValues(forKeys: [.fileSizeKey, .contentTypeKey, .isDirectoryKey])
    guard about.isDirectory != true else { throw PickedItem.Unreadable() }
    let type =
      about.contentType ?? UTType(filenameExtension: url.pathExtension) ?? .data
    let limit = type.conforms(to: .image) ? Preparation.largestRead : Workspace.largestFile
    guard about.fileSize ?? 0 <= limit else { throw WorkspaceError.tooLarge }
    self.init(
      data: try Data(contentsOf: url), name: name ?? url.lastPathComponent, type: type,
      isLive: isLive, isPhoto: isPhoto)
  }
}

/// Something the owner picked, wherever it is from. It is read only when its turn comes, so thirty large photos are
/// never in memory together.
public struct PickedItem: Sendable {
  struct Unreadable: Error {}

  let load: @MainActor @Sendable () async throws -> PickedFile
  /// From the photos, where one may lie in iCloud and take its time.
  let isPhoto: Bool

  public init(
    isPhoto: Bool = false, load: @escaping @MainActor @Sendable () async throws -> PickedFile
  ) {
    self.isPhoto = isPhoto
    self.load = load
  }

  public init(_ file: PickedFile) { self.init(isPhoto: file.isPhoto) { file } }

  /// From the file panel, which names files where they lie.
  init(url: URL) { self.init { try await Self.read(url) } }

  @concurrent nonisolated private static func read(_ url: URL) async throws -> PickedFile {
    try PickedFile(at: url)
  }

  /// From the photo picker, which runs outside the app and hands over only what was picked.
  init(_ photo: PhotosPickerItem) {
    let types = photo.supportedContentTypes
    let isLive = types.contains { $0.conforms(to: .livePhoto) }
    let isFilm = !isLive && types.contains { $0.conforms(to: .movie) }
    self.init(isPhoto: true) {
      if isFilm {
        guard let film = try await photo.loadTransferable(type: Film.self) else {
          throw Unreadable()
        }
        return try film.file.get()
      }
      guard let still = try await photo.loadTransferable(type: Still.self) else {
        throw Unreadable()
      }
      let file = try still.file.get()
      return PickedFile(
        data: file.data, name: file.name, type: file.type, isLive: isLive, isPhoto: true)
    }
  }

  /// The system takes its file away when the closure ends, so it is read in there. What went wrong is kept: the
  /// system would make another error of it.
  private struct Still: Transferable {
    let file: Result<PickedFile, any Error>
    static var transferRepresentation: some TransferRepresentation {
      FileRepresentation(importedContentType: .image) { received in
        Self(file: Result { try PickedFile(at: received.file, isPhoto: true) })
      }
    }
  }
  private struct Film: Transferable {
    let file: Result<PickedFile, any Error>
    static var transferRepresentation: some TransferRepresentation {
      FileRepresentation(importedContentType: .movie) { received in
        Self(file: Result { try PickedFile(at: received.file) })
      }
    }
  }

  /// From the pasteboard, or dropped.
  @MainActor init(_ provider: NSItemProvider) {
    let type =
      provider.registeredContentTypes.first { $0.conforms(to: .data) && !$0.conforms(to: .url) }
      ?? .data
    let name = provider.suggestedName
    // The Finder names the file where it lies, and nothing else.
    let liesOnDisk = provider.hasItemConformingToTypeIdentifier(UTType.fileURL.identifier)
    self.init {
      if liesOnDisk, let url = try await Self.place(of: provider) {
        return try await Self.read(url)
      }
      return try await Self.read(provider, type, name)
    }
  }

  @MainActor private static func place(of provider: NSItemProvider) async throws -> URL? {
    try await withCheckedThrowingContinuation { answer in
      _ = provider.loadObject(ofClass: URL.self) { url, problem in
        if let problem { answer.resume(throwing: problem) } else { answer.resume(returning: url) }
      }
    }
  }

  @MainActor private static func read(
    _ provider: NSItemProvider, _ type: UTType, _ name: String?
  ) async throws -> PickedFile {
    try await withCheckedThrowingContinuation { answer in
      _ = provider.loadFileRepresentation(for: type) { url, _, _ in
        answer.resume(
          with: Result {
            guard let url else { throw Unreadable() }
            return try PickedFile(at: url, name: Self.name(name, type, else: url))
          })
      }
    }
  }

  /// The pasteboard names a file with or without its ending, and a picture not at all.
  nonisolated static func name(_ given: String?, _ type: UTType, else url: URL) -> String {
    let ending = type.preferredFilenameExtension ?? url.pathExtension
    guard let given, !given.isEmpty else {
      return type.conforms(to: .image) ? "Picture.\(ending)" : url.lastPathComponent
    }
    let hasEnding = !(given as NSString).pathExtension.isEmpty
    return hasEnding || ending.isEmpty ? given : "\(given).\(ending)"
  }
}

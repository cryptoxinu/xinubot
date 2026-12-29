import Foundation
import UniformTypeIdentifiers
import XinuProtocol
import XinuSync

/// A file that another app shared, made ready as one that was picked here (R-182): of a picture goes the copy without
/// its place and without what the camera noted, and of a film the film without its place.
public struct SharedAttachment: Sendable {
  public let block: AttachmentBlock
  /// No such copy could be made. It goes as it came, and tells or may tell where it was taken or with which camera.
  public let isTelling: Bool
  /// The owner is told once what happens to photos (`PhotoWarning`).
  public let isPicture: Bool
}

extension Workspace {
  public func attachShared(
    _ data: Data, name: String, mediaType: String
  ) async throws -> SharedAttachment {
    let type =
      UTType(mimeType: mediaType)
      ?? UTType(filenameExtension: (name as NSString).pathExtension) ?? .data
    let file = PickedFile(data: data, name: name, type: type)
    let ready = await Preparation.of(file) { try await self.viewerCopy($0, named: $1) }
    // One that calls itself a picture and that nobody here can read may tell anything. A drawing is only words.
    let isRiddle = type.conforms(to: .image) && !type.conforms(to: .svg) && !ready.isPicture
    let block = try await attach(
      ready.copy ?? PickedFile(data: data, name: name, type: ready.type))
    return SharedAttachment(
      block: block,
      isTelling: ready.copy == nil && (ready.hasPlace || ready.hasNotes || isRiddle),
      isPicture: ready.isPicture || type.conforms(to: .image))
  }

  func attach(_ file: PickedFile) async throws -> AttachmentBlock {
    try await attach(
      file.data, name: file.name,
      mediaType: file.type.preferredMIMEType ?? "application/octet-stream")
  }
}

import CoreTransferable
import Foundation
import SwiftUI
import UniformTypeIdentifiers
import XinuCards

/// A file on its way to another app: dragged, or handed over by the sheet of the system. Its bytes are asked for only
/// when somebody takes them.
struct SharedFile: Transferable, Sendable {
  let name: String
  let type: UTType?
  /// The copy goes with the store, or at the next start: nobody says when the other app is done with it.
  private let copy: @MainActor @Sendable () async throws -> URL

  @MainActor init(_ file: ShownFile, host: any StageHost) {
    name = file.name
    copy = {
      guard !host.isOver else { throw CancellationError() }
      let data = try await host.blob(file.blob)
      guard !host.isOver else { throw CancellationError() }
      return try await host.viewerCopy(data, named: file.name)
    }
    type = UTType(filenameExtension: (file.name as NSString).pathExtension)
  }

  /// The most exact kind first, so that an app that takes pictures sees one.
  static var transferRepresentation: some TransferRepresentation {
    FileRepresentation(exportedContentType: .jpeg) { try await $0.sent() }
      .exportingCondition { $0.type == .jpeg }
    FileRepresentation(exportedContentType: .png) { try await $0.sent() }
      .exportingCondition { $0.type == .png }
    FileRepresentation(exportedContentType: .heic) { try await $0.sent() }
      .exportingCondition { $0.type == .heic }
    FileRepresentation(exportedContentType: .gif) { try await $0.sent() }
      .exportingCondition { $0.type == .gif }
    FileRepresentation(exportedContentType: .webP) { try await $0.sent() }
      .exportingCondition { $0.type == .webP }
    FileRepresentation(exportedContentType: .pdf) { try await $0.sent() }
      .exportingCondition { $0.type == .pdf }
    FileRepresentation(exportedContentType: .data) { try await $0.sent() }
      .suggestedFileName { $0.name }
  }

  private func sent() async throws -> SentTransferredFile {
    SentTransferredFile(try await copy())
  }
}

extension View {
  /// The file goes along to the Finder or another app. It is loaded and written only when it is dropped there. A lost one
  /// has nothing to give, and what is signed stays on its sheet.
  @ViewBuilder func dragsOut(_ file: ShownFile, from stage: Stage) -> some View {
    if file.isLost || file.isSigned {
      self
    } else {
      draggable(SharedFile(file, host: stage.host)) { Text(verbatim: file.name) }
    }
  }
}

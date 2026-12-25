import Look
import QuickLookThumbnailing
import SwiftUI
import XinuCards

/// The first page of a document. The system draws it in a process of its own, so a file from outside is never read by
/// the app itself.
@MainActor
enum FirstPage {
  static func draw(_ file: ShownFile, stage: Stage, scale: CGFloat) async throws -> Image? {
    guard file.hasPages else { return nil }
    let data = try await stage.host.unaskedBlob(file.blob)
    let url = try await stage.host.viewerCopy(data, named: file.name)
    defer { try? FileManager.default.removeItem(at: url.deletingLastPathComponent()) }
    let request = QLThumbnailGenerator.Request(
      fileAt: url, size: CGSize(width: Size.document, height: Size.document * 2), scale: scale,
      representationTypes: .thumbnail)
    let page = try? await QLThumbnailGenerator.shared.generateBestRepresentation(for: request)
    return page.map { Image(decorative: $0.cgImage, scale: scale) }
  }
}

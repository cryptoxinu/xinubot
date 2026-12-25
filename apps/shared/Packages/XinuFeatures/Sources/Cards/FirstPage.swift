import Look
import QuickLookThumbnailing
import SwiftUI
import XinuCards
import XinuProtocol
import XinuSync

/// What was drawn of a file. It is never shown for another one that takes its place in the same view.
struct DrawnFile {
  var blob: Sha256?
  var image: Image?
  /// The size of a file that is loaded only when the owner taps "Open" or "Save".
  var tooLarge: Int?

  func image(of file: ShownFile) -> Image? { blob == file.blob && !file.isLost ? image : nil }
  func size(of file: ShownFile) -> Int? { blob == file.blob ? tooLarge : nil }
}

extension View {
  /// Draws a file once, and anew when another takes its place. It comes only over a verified link, so it is asked for
  /// again when there is one.
  func draws(
    _ file: ShownFile, from stage: Stage, into drawn: Binding<DrawnFile>,
    _ draw: @escaping () async throws -> Image?
  ) -> some View {
    task(id: "\(file.blob) \(stage.host.link.isLive) \(file.isLost)") {
      guard !file.isLost, drawn.wrappedValue.image(of: file) == nil else { return }
      var next = DrawnFile(blob: file.blob)
      do { next.image = try await draw() } catch {
        next.tooLarge = (error as? AnswerTooLarge)?.size
      }
      if !Task.isCancelled { drawn.wrappedValue = next }
    }
  }
}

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

import CoreGraphics
import Foundation
import ImageIO
import UniformTypeIdentifiers
import Vision
import XinuSync

/// Reads what stands on a photo of a card or a paper, on this device and with no network. What it read is sorted by the
/// Mac (R-522), and nobody here keeps it.
enum PhotoReader {
  struct NoPicture: Error {}

  /// Enough for the small letters of a passport, and less than the largest photos have.
  private static let largestSide = 4_096
  /// A paper that somebody scans can have several sides.
  private static let mostPages = 10
  private static let pointsToPixels: CGFloat = 3
  /// What the Mac takes at once.
  static let mostText = 60_000

  @concurrent nonisolated static func text(in data: Data) async throws -> String {
    let text = try pictures(in: data).map(words).filter { !$0.isEmpty }.joined(separator: "\n\n")
    return String(text.prefix(mostText))
  }

  /// A photo of a message by its bytes alone. A HEIC and a JPEG have no name there.
  static func original(_ data: Data) -> VaultOriginal {
    let type =
      data.starts(with: Array("%PDF".utf8))
      ? UTType.pdf
      : CGImageSourceCreateWithData(data as CFData, nil).flatMap(CGImageSourceGetType)
        .flatMap { UTType($0 as String) } ?? .data
    let name = type == .pdf ? "Scan" : "Photo"
    return VaultOriginal(
      data: data, name: type.preferredFilenameExtension.map { "\(name).\($0)" } ?? name,
      type: type.preferredMIMEType ?? "application/octet-stream")
  }

  /// The picture itself, or the first pages of a PDF.
  @concurrent nonisolated static func pictures(of data: Data) async throws -> [CGImage] {
    try pictures(in: data)
  }

  nonisolated private static func pictures(in data: Data) throws -> [CGImage] {
    data.starts(with: Array("%PDF".utf8)) ? try pages(of: data) : [try picture(data)]
  }

  nonisolated private static func picture(_ data: Data) throws -> CGImage {
    let options: [CFString: Any] = [
      kCGImageSourceCreateThumbnailFromImageAlways: true,
      kCGImageSourceCreateThumbnailWithTransform: true,
      kCGImageSourceThumbnailMaxPixelSize: largestSide,
      kCGImageSourceShouldCache: false,
    ]
    guard let source = CGImageSourceCreateWithData(data as CFData, nil),
      let image = CGImageSourceCreateThumbnailAtIndex(source, 0, options as CFDictionary)
    else { throw NoPicture() }
    return image
  }

  nonisolated private static func pages(of data: Data) throws -> [CGImage] {
    guard let provider = CGDataProvider(data: data as CFData), let file = CGPDFDocument(provider),
      file.numberOfPages > 0
    else { throw NoPicture() }
    return try (1...min(file.numberOfPages, mostPages)).compactMap(file.page(at:)).map(drawn)
  }

  nonisolated private static func drawn(_ page: CGPDFPage) throws -> CGImage {
    let box = page.getBoxRect(.mediaBox)
    let longest = max(box.width, box.height)
    guard longest > 0 else { throw NoPicture() }
    let scale = min(pointsToPixels, CGFloat(largestSide) / longest)
    let size = CGSize(width: box.width * scale, height: box.height * scale)
    guard
      let canvas = CGContext(
        data: nil, width: max(1, Int(size.width)), height: max(1, Int(size.height)),
        bitsPerComponent: 8, bytesPerRow: 0, space: CGColorSpaceCreateDeviceRGB(),
        bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue)
    else { throw NoPicture() }
    canvas.setFillColor(CGColor(red: 1, green: 1, blue: 1, alpha: 1))
    canvas.fill(CGRect(origin: .zero, size: size))
    canvas.scaleBy(x: scale, y: scale)
    canvas.translateBy(x: -box.minX, y: -box.minY)
    canvas.drawPDFPage(page)
    guard let image = canvas.makeImage() else { throw NoPicture() }
    return image
  }

  nonisolated private static func words(in image: CGImage) throws -> String {
    let request = VNRecognizeTextRequest()
    request.recognitionLevel = .accurate
    // It would make words of the figures and signs that count here.
    request.usesLanguageCorrection = false
    try VNImageRequestHandler(cgImage: image).perform([request])
    return rows(
      (request.results ?? []).compactMap { line in
        line.topCandidates(1).first.map { ($0.string, line.boundingBox) }
      })
  }

  /// The lines from top to bottom. What stands at one height is one line, as the four parts of a card's number are.
  nonisolated static func rows(_ lines: [(text: String, box: CGRect)]) -> String {
    var rows: [[(text: String, box: CGRect)]] = []
    for line in lines.sorted(by: { $0.box.midY > $1.box.midY }) {
      if let first = rows.last?.first,
        abs(first.box.midY - line.box.midY) < min(first.box.height, line.box.height) / 2
      {
        rows[rows.count - 1].append(line)
      } else {
        rows.append([line])
      }
    }
    return rows.map { row in
      row.sorted { $0.box.minX < $1.box.minX }.map(\.text).joined(separator: "  ")
    }.joined(separator: "\n")
  }
}

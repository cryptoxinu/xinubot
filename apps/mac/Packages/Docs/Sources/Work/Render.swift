import AppKit
import CoreGraphics
import DocsAsk
import Foundation
import ImageIO
import PDFKit

/// No picture of a page has more dots, and the daemon believes no other.
let mostDots = 40_000_000
/// What all pictures of one step may take on the disk. The daemon asks for a few pages at a time, and those need far less.
let mostOfStep = 2_000_000_000

func opened(_ file: URL) throws -> PDFDocument {
  guard let data = try? Data(contentsOf: file, options: .mappedIfSafe),
    let pdf = PDFDocument(data: data)
  else { throw DocsEnd.notAFile }
  guard !pdf.isLocked else { throw DocsEnd.password }
  return pdf
}

/// The size of a page as it is seen, in points.
func seen(_ page: PDFPage) -> CGSize {
  let box = page.bounds(for: .cropBox)
  return page.rotation % 180 == 0 ? box.size : CGSize(width: box.height, height: box.width)
}

/// What the daemon leaves out of a new file as well: a signature counts for the file that was signed and for no other, and
/// what opens or plays something is no part of what a page says.
private func isLeftOut(_ note: PDFAnnotation) -> Bool {
  let kind = note.type ?? ""
  if kind == "Widget" { return note.widgetFieldType == .signature }
  return ["FileAttachment", "Sound", "Movie", "Screen", "RichMedia", "3D"].contains(kind)
}

/// A page with what stands on it, upright. `turn`: clockwise, on top of the turn that the page has.
func drawn(_ page: PDFPage, turn: Int, scale: (CGSize) -> CGFloat) throws -> CGContext {
  let before = page.rotation
  page.rotation = (before + turn) % 360
  defer { page.rotation = before }
  for note in page.annotations where isLeftOut(note) { note.shouldDisplay = false }
  let size = seen(page)
  let by = scale(size)
  // Asked before any room is taken, and in numbers that cannot run over.
  guard size.width > 0, size.height > 0, by.isFinite,
    Double(size.width * by) * Double(size.height * by) <= Double(mostDots)
  else { throw DocsEnd.tooLarge }
  let width = max(1, Int((size.width * by).rounded()))
  let height = max(1, Int((size.height * by).rounded()))
  guard
    let context = CGContext(
      data: nil, width: width, height: height, bitsPerComponent: 8, bytesPerRow: width * 4,
      space: CGColorSpace(name: CGColorSpace.sRGB)!,
      bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue)
  else { throw DocsEnd.tooLarge }
  context.setFillColor(CGColor(srgbRed: 1, green: 1, blue: 1, alpha: 1))
  context.fill(CGRect(x: 0, y: 0, width: width, height: height))
  context.scaleBy(x: CGFloat(width) / size.width, y: CGFloat(height) / size.height)
  page.draw(with: .cropBox, to: context)
  return context
}

/// Three bytes for each dot, the first row at the top, packed as plain deflate.
func packed(_ context: CGContext) throws -> Data {
  guard let dots = context.data else { throw DocsEnd.broken }
  let from = dots.assumingMemoryBound(to: UInt8.self)
  var out = [UInt8](repeating: 0, count: context.width * context.height * 3)
  var to = 0
  for y in 0..<context.height {
    var at = y * context.bytesPerRow
    for _ in 0..<context.width {
      out[to] = from[at]
      out[to + 1] = from[at + 1]
      out[to + 2] = from[at + 2]
      to += 3
      at += 4
    }
  }
  return try (Data(out) as NSData).compressed(using: .zlib) as Data
}

/// Gives how many bytes it takes.
func written(_ context: CGContext, to place: URL) throws -> Int {
  let data = NSMutableData()
  guard let image = context.makeImage(),
    let target = CGImageDestinationCreateWithData(data, "public.png" as CFString, 1, nil)
  else { throw DocsEnd.broken }
  CGImageDestinationAddImage(target, image, nil)
  guard CGImageDestinationFinalize(target) else { throw DocsEnd.broken }
  try data.write(to: place)
  return data.length
}

/// `p-<n>.png` or `p-<n>.raw` for each page that was asked for, and `sizes.json`.
func render(_ step: Step) throws {
  let files = try step.ask.files.indices.map { try opened(step.file($0)) }
  let (edge, dpi) = (step.ask.edge, step.ask.dpi ?? 72)
  var sizes: [[Int]] = []
  var bytes = 0
  for (n, one) in (step.ask.pages ?? []).enumerated() {
    try autoreleasepool {
      guard files.indices.contains(one.file), let page = files[one.file].page(at: one.page - 1)
      else { throw DocsEnd.noSuchPage }
      let context = try drawn(page, turn: one.turn ?? 0) { size in
        edge.map { CGFloat($0) / max(size.width, size.height) } ?? CGFloat(dpi) / 72
      }
      let place = step.out.appending(path: "p-\(n + 1)")
      if step.ask.form == .png {
        bytes += try written(context, to: place.appendingPathExtension("png"))
      } else {
        let dots = try packed(context)
        try dots.write(to: place.appendingPathExtension("raw"))
        bytes += dots.count
      }
      guard bytes <= mostOfStep else { throw DocsEnd.tooLarge }
      sizes.append([context.width, context.height])
      try step.ready()
    }
  }
  try step.keep(sizes, as: "sizes.json")
}

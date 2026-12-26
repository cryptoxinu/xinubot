import AppKit
import CoreGraphics
import Foundation
import ImageIO
import PDFKit

struct Fault: Error, CustomStringConvertible {
  let description: String
  init(_ text: String) { description = text }
}

func opened(_ path: String) throws -> PDFDocument {
  guard let file = PDFDocument(url: URL(fileURLWithPath: path)) else {
    throw Fault("the framework does not open it")
  }
  guard !file.isLocked else { throw Fault("it asks for a password") }
  return file
}

func bitmap(_ width: Int, _ height: Int) throws -> CGContext {
  guard
    let context = CGContext(
      data: nil, width: width, height: height, bitsPerComponent: 8, bytesPerRow: width * 4,
      space: CGColorSpace(name: CGColorSpace.sRGB)!,
      bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue)
  else { throw Fault("no room to draw") }
  context.setFillColor(CGColor(srgbRed: 1, green: 1, blue: 1, alpha: 1))
  context.fill(CGRect(x: 0, y: 0, width: width, height: height))
  return context
}

/// The size of a page as it is seen, in points.
func seen(_ page: PDFPage) -> CGSize {
  let box = page.bounds(for: .cropBox)
  return page.rotation % 180 == 0 ? box.size : CGSize(width: box.height, height: box.width)
}

/// Draws a page with what stands on it, upright. `turn`: clockwise, on top of the turn that the page has.
/// `areas`: painted over in black, in points from the upper left corner of the page as it is seen.
func drawn(
  _ page: PDFPage, scale: CGFloat, turn: Int = 0, areas: [[Double]] = [], bare: Bool = false
) throws -> CGContext {
  for note in page.annotations where bare && note.type == "Widget" { note.shouldDisplay = false }
  let before = page.rotation
  page.rotation = (before + turn) % 360
  defer { page.rotation = before }
  let size = seen(page)
  let width = max(1, Int((size.width * scale).rounded()))
  let height = max(1, Int((size.height * scale).rounded()))
  let context = try bitmap(width, height)
  context.saveGState()
  context.scaleBy(x: CGFloat(width) / size.width, y: CGFloat(height) / size.height)
  page.draw(with: .cropBox, to: context)
  context.restoreGState()
  context.setFillColor(CGColor(srgbRed: 0, green: 0, blue: 0, alpha: 1))
  let by = Double(scale)
  for area in areas where area.count == 4 {
    let place = CGRect(
      x: area[0] * by, y: Double(height) - (area[1] + area[3]) * by,
      width: area[2] * by, height: area[3] * by)
    context.fill(place.integral)
  }
  return context
}

/// Three bytes for each dot, the first row at the top, packed as plain deflate.
func packed(_ context: CGContext) throws -> Data {
  guard let data = context.data else { throw Fault("no dots") }
  let (width, height, row) = (context.width, context.height, context.bytesPerRow)
  let from = data.assumingMemoryBound(to: UInt8.self)
  var out = [UInt8](repeating: 0, count: width * height * 3)
  var to = 0
  for y in 0..<height {
    var at = y * row
    for _ in 0..<width {
      out[to] = from[at]
      out[to + 1] = from[at + 1]
      out[to + 2] = from[at + 2]
      to += 3
      at += 4
    }
  }
  return try (Data(out) as NSData).compressed(using: .zlib) as Data
}

func written(_ image: CGImage, as type: String, to path: String, quality: Double = 1) throws {
  guard
    let target = CGImageDestinationCreateWithURL(
      URL(fileURLWithPath: path) as CFURL, type as CFString, 1, nil)
  else { throw Fault("no place for a picture") }
  CGImageDestinationAddImage(
    target, image, [kCGImageDestinationLossyCompressionQuality: quality] as CFDictionary)
  guard CGImageDestinationFinalize(target) else { throw Fault("the picture was not written") }
}

func loadedPicture(_ path: String) throws -> CGImage {
  guard let source = CGImageSourceCreateWithURL(URL(fileURLWithPath: path) as CFURL, nil),
    let image = CGImageSourceCreateImageAtIndex(source, 0, nil)
  else { throw Fault("no picture at the place given") }
  return image
}

func reading(_ file: PDFDocument) -> [String: Any] {
  var pages: [[String: Any]] = []
  var fields: [[String: Any]] = []
  var comments: [String] = []
  for n in 0..<file.pageCount {
    autoreleasepool {
      guard let page = file.page(at: n) else { return }
      let size = seen(page)
      pages.append([
        "width": Double(size.width), "height": Double(size.height), "turn": page.rotation,
        "text": page.string ?? "",
      ])
      for note in page.annotations {
        if let name = note.fieldName {
          fields.append(["name": name, "value": note.widgetStringValue ?? ""])
        } else if let text = note.contents, !text.isEmpty {
          comments.append(text)
        }
      }
    }
  }
  var facts: [String: String] = [:]
  for (key, value) in file.documentAttributes ?? [:] { facts["\(key)"] = "\(value)" }
  return [
    "pages": pages, "fields": fields, "comments": comments, "information": facts,
    "encrypted": file.isEncrypted,
  ]
}

/// A new PDF of pictures alone, each as large as the page it was drawn from.
func rebuilt(_ pictures: [String], _ sizes: [[Double]], to path: String) throws {
  guard let file = CGContext(URL(fileURLWithPath: path) as CFURL, mediaBox: nil, nil) else {
    throw Fault("no place for a file")
  }
  for (n, place) in pictures.enumerated() {
    try autoreleasepool {
      let image = try loadedPicture(place)
      var box = CGRect(x: 0, y: 0, width: sizes[n][0], height: sizes[n][1])
      file.beginPage(mediaBox: &box)
      file.draw(image, in: box)
      file.endPage()
    }
  }
  file.closePDF()
}

import AppKit
import Foundation
import ImageIO

/// Invented files, made when a test asks for them.
enum Fixture {
  /// A PDF of these objects, the first one being its catalogue.
  static func pdf(_ objects: [String]) -> Data {
    var out = "%PDF-1.7\n"
    var places: [Int] = []
    for (n, object) in objects.enumerated() {
      places.append(out.utf8.count)
      out += "\(n + 1) 0 obj\n\(object)\nendobj\n"
    }
    let start = out.utf8.count
    out += "xref\n0 \(objects.count + 1)\n0000000000 65535 f \n"
    for place in places { out += String(format: "%010d 00000 n \n", place) }
    out += "trailer\n<< /Size \(objects.count + 1) /Root 1 0 R >>\nstartxref\n\(start)\n%%EOF\n"
    return Data(out.utf8)
  }
  static func stream(_ steps: String, _ more: String = "") -> String {
    "<< \(more) /Length \(steps.utf8.count) >>\nstream\n\(steps)\nendstream"
  }

  /// One upright sheet of 200 by 400 with red at its top, and the same one turned to its side.
  static let two = pdf([
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R 4 0 R] /Count 2 >>",
    page("/Contents 5 0 R"), page("/Contents 5 0 R /Rotate 90"),
    stream("1 0 0 rg 0 300 200 100 re f 0 g BT /F1 18 Tf 20 200 Td (The heron waits) Tj ET"),
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
  ])
  private static func page(_ more: String) -> String {
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 400] "
      + "/Resources << /Font << /F1 6 0 R >> >> \(more) >>"
  }

  /// A field for a name, one for a signature and a file that hangs on the page, each a patch of its own colour.
  static let fields: Data = {
    let look = { (colour: String) in
      stream("\(colour) rg 0 0 100 50 re f", "/Type /XObject /Subtype /Form /BBox [0 0 100 50]")
    }
    let note = { (kind: String, low: Int, own: Int) in
      "<< /Type /Annot \(kind) /Rect [50 \(low) 150 \(low + 50)] /F 4 /P 3 0 R "
        + "/AP << /N \(own) 0 R >> >>"
    }
    return pdf([
      "<< /Type /Catalog /Pages 2 0 R /AcroForm << /Fields [4 0 R 5 0 R] >> >>",
      "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
      "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 400] /Annots [4 0 R 5 0 R 6 0 R] >>",
      note("/Subtype /Widget /FT /Tx /T (Name) /V (Wren Alderlake)", 300, 7),
      note("/Subtype /Widget /FT /Sig /T (Signed)", 200, 8),
      note("/Subtype /FileAttachment /Contents (a list)", 100, 9),
      look("0 0.5 0"), look("1 0 0"), look("0 0 1"),
    ])
  }()

  /// A sheet as large as a hall.
  static let vast = pdf([
    "<< /Type /Catalog /Pages 2 0 R >>", "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 14400 14400] >>",
  ])

  /// Pages of dots without any order, each 2000 by 2000 at 300 dots an inch, which nothing can pack into fewer bytes. No
  /// page is like another one: a picture that comes again may be kept once in a file.
  static func noise(pages: Int) -> Data {
    let out = NSMutableData()
    var box = CGRect(x: 0, y: 0, width: 480, height: 480)
    let made = CGContext(consumer: CGDataConsumer(data: out)!, mediaBox: &box, nil)!
    for _ in 0..<pages {
      made.beginPage(mediaBox: &box)
      made.draw(noise(), in: box)
      made.endPage()
    }
    made.closePDF()
    return out as Data
  }
  private static func noise() -> CGImage {
    var dots = Data(count: 2000 * 2000 * 4)
    dots.withUnsafeMutableBytes { arc4random_buf($0.baseAddress!, $0.count) }
    return CGImage(
      width: 2000, height: 2000, bitsPerComponent: 8, bitsPerPixel: 32, bytesPerRow: 8000,
      space: CGColorSpace(name: CGColorSpace.sRGB)!,
      bitmapInfo: CGBitmapInfo(rawValue: CGImageAlphaInfo.noneSkipLast.rawValue),
      provider: CGDataProvider(data: dots as CFData)!, decode: nil, shouldInterpolate: false,
      intent: .defaultIntent)!
  }

  static func picture(_ lines: [String]) -> CGImage {
    let context = CGContext(
      data: nil, width: 1200, height: 600, bitsPerComponent: 8, bytesPerRow: 0,
      space: CGColorSpace(name: CGColorSpace.sRGB)!,
      bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)!
    NSGraphicsContext.saveGraphicsState()
    defer { NSGraphicsContext.restoreGraphicsState() }
    NSGraphicsContext.current = NSGraphicsContext(cgContext: context, flipped: false)
    NSColor.white.set()
    NSRect(x: 0, y: 0, width: 1200, height: 600).fill()
    for (n, line) in lines.enumerated() {
      (line as NSString).draw(
        at: NSPoint(x: 120, y: 480 - n * 120),
        withAttributes: [.font: NSFont.systemFont(ofSize: 48), .foregroundColor: NSColor.black])
    }
    return context.makeImage()!
  }
  static func encoded(_ image: CGImage, as type: String) -> Data {
    let out = NSMutableData()
    let target = CGImageDestinationCreateWithData(out, type as CFString, 1, nil)!
    CGImageDestinationAddImage(target, image, nil)
    precondition(CGImageDestinationFinalize(target))
    return out as Data
  }
}

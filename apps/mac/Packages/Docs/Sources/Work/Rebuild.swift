import CoreGraphics
import DocsAsk
import Foundation

/// What the new file may take, as the daemon reads no larger one back.
let mostOfFile = 50 * 1024 * 1024

/// `rebuilt.pdf`: a new file of pictures alone, each as large as the page it was drawn from, with the areas of that page
/// painted over in black in the picture itself. Nothing of the file that was opened is carried over. Beside it `p-<n>.png`,
/// the same pictures, and `sizes.json`. It ends as soon as the file is too large, and is asked again for fewer dots.
func rebuild(_ step: Step) throws {
  let files = try step.ask.files.indices.map { try opened(step.file($0)) }
  let by = CGFloat(step.ask.dpi ?? 72) / 72
  let place = step.out.appending(path: "rebuilt.pdf")
  guard let made = CGContext(place as CFURL, mediaBox: nil, nil) else { throw DocsEnd.broken }
  var sizes: [[Int]] = []
  var bytes = 0
  for (n, one) in (step.ask.pages ?? []).enumerated() {
    try autoreleasepool {
      guard files.indices.contains(one.file), let page = files[one.file].page(at: one.page - 1)
      else { throw DocsEnd.noSuchPage }
      let context = try drawn(page, turn: one.turn ?? 0) { _ in by }
      paint(one.areas ?? [], on: context)
      let own = step.out.appending(path: "p-\(n + 1).png")
      bytes += try written(context, to: own)
      let shape = seen(page)
      let turned = (one.turn ?? 0) % 180 != 0
      var box = CGRect(
        x: 0, y: 0, width: turned ? shape.height : shape.width,
        height: turned ? shape.width : shape.height)
      made.beginPage(mediaBox: &box)
      made.draw(try picture(own), in: box)
      made.endPage()
      sizes.append([context.width, context.height])
      guard bytes <= mostOfStep, size(of: place) <= mostOfFile else { throw DocsEnd.tooLarge }
      try step.ready()
    }
  }
  made.closePDF()
  guard size(of: place) <= mostOfFile else { throw DocsEnd.tooLarge }
  try step.keep(sizes, as: "sizes.json")
}

private func size(of file: URL) -> Int {
  // Not by the values of the URL, which it remembers from the page before.
  let facts = try? FileManager.default.attributesOfItem(atPath: file.path(percentEncoded: false))
  return (facts?[.size] as? Int) ?? 0
}

/// Whole dots, so that no soft edge lets through what stands under it.
private func paint(_ areas: [StepAsk.Area], on context: CGContext) {
  let (width, height) = (CGFloat(context.width), CGFloat(context.height))
  context.saveGState()
  defer { context.restoreGState() }
  context.concatenate(context.ctm.inverted())
  context.setBlendMode(.copy)
  context.setFillColor(CGColor(srgbRed: 0, green: 0, blue: 0, alpha: 1))
  for area in areas {
    let place = CGRect(
      x: area.left * width, y: (1 - area.bottom) * height,
      width: (area.right - area.left) * width, height: (area.bottom - area.top) * height)
    context.fill(place.integral)
  }
}

import CoreGraphics
import DocsAsk
import Foundation

/// `rebuilt.pdf`: a new file of pictures alone, each as large as the page it was drawn from, with the areas of that page
/// painted over in black in the picture itself. Nothing of the file that was opened is carried over. Beside it `p-<n>.png`,
/// the same pictures, and `sizes.json`.
func rebuild(_ step: Step) throws {
  let files = try step.ask.files.indices.map { try opened(step.file($0)) }
  let by = CGFloat(step.ask.dpi ?? 72) / 72
  let place = step.out.appending(path: "rebuilt.pdf")
  guard let made = CGContext(place as CFURL, mediaBox: nil, nil) else { throw DocsEnd.broken }
  var sizes: [[Int]] = []
  for (n, one) in (step.ask.pages ?? []).enumerated() {
    try autoreleasepool {
      guard files.indices.contains(one.file), let page = files[one.file].page(at: one.page - 1)
      else { throw DocsEnd.noSuchPage }
      let context = try drawn(page, turn: one.turn ?? 0) { _ in by }
      paint(one.areas ?? [], on: context)
      let own = step.out.appending(path: "p-\(n + 1).png")
      try written(context, to: own)
      let size = seen(page)
      let turned = (one.turn ?? 0) % 180 != 0
      var box = CGRect(
        x: 0, y: 0, width: turned ? size.height : size.width,
        height: turned ? size.width : size.height)
      made.beginPage(mediaBox: &box)
      made.draw(try picture(own), in: box)
      made.endPage()
      sizes.append([context.width, context.height])
      try step.ready()
    }
  }
  made.closePDF()
  try step.keep(sizes, as: "sizes.json")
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

import DocsAsk
import Foundation
import PDFKit

struct ReadFile: Encodable {
  struct Page: Encodable {
    /// In points, as the page is seen.
    let width: Double
    let height: Double
    let text: String
    let words: [Word]?
  }
  /// A word of the page, the value of a field or a note. Without a place nobody can tell where it is seen.
  struct Word: Encodable {
    let text: String
    let area: StepAsk.Area?
  }
  struct Field: Encodable {
    let name: String
    let value: String
  }
  var pages: [Page] = []
  var fields: [Field] = []
  var comments: [String] = []
}

/// `read.json`: the words of each page, and what stands in fields and comments, as the framework of the Mac finds them.
func read(_ step: Step) throws {
  let file = try opened(step.file(0))
  var found = ReadFile()
  for n in 0..<file.pageCount {
    try autoreleasepool {
      // A page that cannot be read has to be missed, not passed over.
      guard let page = file.page(at: n) else { return }
      let size = seen(page)
      found.pages.append(
        .init(
          width: size.width, height: size.height, text: page.string ?? "",
          words: step.ask.places == true ? words(on: page) : nil))
      for note in page.annotations {
        if let name = note.fieldName {
          found.fields.append(.init(name: name, value: note.widgetStringValue ?? ""))
        } else if let text = note.contents, !text.isEmpty {
          found.comments.append(text)
        }
      }
      try step.ready()
    }
  }
  try step.keep(found, as: "read.json")
}

/// The words of a page in the order of its text, then what stands in its fields and notes.
private func words(on page: PDFPage) -> [ReadFile.Word] {
  let all = page.string ?? ""
  var out: [ReadFile.Word] = []
  var at = all.startIndex
  while let from = all[at...].firstIndex(where: { !$0.isWhitespace }) {
    let to = all[from...].firstIndex(where: \.isWhitespace) ?? all.endIndex
    let text = String(all[from..<to])
    out.append(.init(text: text, area: area(of: NSRange(from..<to, in: all), text, on: page)))
    at = to
  }
  for note in page.annotations {
    if note.fieldName != nil {
      if let value = note.widgetStringValue, !value.isEmpty {
        out.append(.init(text: value, area: seen(note.bounds, on: page)))
      }
    } else if let text = note.contents, !text.isEmpty {
      // Any other note shows a sign on the page and its words elsewhere.
      out.append(
        .init(text: text, area: note.type == "FreeText" ? seen(note.bounds, on: page) : nil))
    }
  }
  return out
}

/// Nil when the framework finds other words at this place than its own text has there: a wrong place would be worse than none.
private func area(of range: NSRange, _ text: String, on page: PDFPage) -> StepAsk.Area? {
  guard let found = page.selection(for: range),
    found.string?.filter({ !$0.isWhitespace }) == text
  else { return nil }
  return seen(found.bounds(for: page), on: page)
}

/// A place in the space of the page, as part of the page as it is seen. Nil when nothing of it is seen.
private func seen(_ place: CGRect, on page: PDFPage) -> StepAsk.Area? {
  let box = page.bounds(for: .cropBox)
  let part = place.intersection(box)
  guard !part.isNull, part.width > 0, part.height > 0 else { return nil }
  var (left, right) = ((part.minX - box.minX) / box.width, (part.maxX - box.minX) / box.width)
  var (top, bottom) = ((box.maxY - part.maxY) / box.height, (box.maxY - part.minY) / box.height)
  // Clockwise, a quarter at a time.
  for _ in 0..<(((page.rotation % 360) + 360) % 360) / 90 {
    (left, top, right, bottom) = (1 - bottom, left, 1 - top, right)
  }
  let within = { (n: CGFloat) in Double(min(1, max(0, n))) }
  return .init(left: within(left), top: within(top), right: within(right), bottom: within(bottom))
}

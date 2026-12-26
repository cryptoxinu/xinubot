import Foundation
import PDFKit

struct ReadFile: Encodable {
  struct Page: Encodable {
    /// In points, as the page is seen.
    let width: Double
    let height: Double
    let text: String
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
        .init(width: size.width, height: size.height, text: page.string ?? ""))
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

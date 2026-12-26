import AppKit
import HelperCore
import XinuProtocol

/// The page `docs/operations/loss-export-retirement.md` as it goes on paper, with what this installation has filled in:
/// names and places, and never a value. It lives as long as its window. It is not saved, logged or in a backup.
struct LossPage: Equatable {
  enum Block: Equatable {
    case title(String)
    case section(String)
    case text(String)
    /// `mark` is a bullet or the number of a step.
    case item(mark: String, String)
    /// One thing to end, with a box to tick.
    case loss(name: String, place: String)
  }
  let blocks: [Block]

  /// Nil when the app came without the page.
  static func read(from bundle: Bundle = .main) -> String? {
    bundle.url(forResource: "loss-export-retirement", withExtension: "md")
      .flatMap { try? String(contentsOf: $0, encoding: .utf8) }
  }

  init(page: String, losses: [LossItem], day: String) {
    blocks =
      Self.blocks(of: page) + [
        .section("The printed list"),
        .text(
          losses.isEmpty
            ? "On \(day) nothing was connected and no device was paired."
            : "What to end when the Mac that runs Xinu Bot is lost, in this order. As of \(day)."),
      ] + losses.map { .loss(name: plainLine($0.name), place: plainLine($0.where)) }
  }

  /// Reads the few forms that the page uses: headings, paragraphs, bullets and steps, each cut into lines.
  private static func blocks(of page: String) -> [Block] {
    var all: [Block] = []
    var isOpen = false
    for line in page.split(separator: "\n", omittingEmptySubsequences: false) {
      let words = line.trimmingCharacters(in: .whitespaces)
      if words.isEmpty {
        isOpen = false
      } else if let head = line.wholeMatch(of: /(##?) (.+)/) {
        all.append(head.1 == "#" ? .title(String(head.2)) : .section(String(head.2)))
        isOpen = false
      } else if let step = line.wholeMatch(of: /(-|\d+\.) (.+)/) {
        all.append(.item(mark: step.1 == "-" ? "•" : String(step.1), String(step.2)))
        isOpen = true
      } else if isOpen, let last = all.popLast() {
        all.append(last.with(more: words))
      } else {
        all.append(.text(words))
        isOpen = true
      }
    }
    return all
  }
}

extension LossPage.Block {
  fileprivate func with(more: String) -> Self {
    switch self {
    case .title(let text): .title("\(text) \(more)")
    case .section(let text): .section("\(text) \(more)")
    case .text(let text): .text("\(text) \(more)")
    case .item(let mark, let text): .item(mark: mark, "\(text) \(more)")
    case .loss: self
    }
  }
}

// MARK: - On paper

extension LossPage {
  /// Room for the mark of an item.
  private static let indent: CGFloat = 20

  /// Black on white, whatever the Mac looks like.
  var written: NSAttributedString {
    let all = NSMutableAttributedString()
    for block in blocks {
      switch block {
      case .title(let text): all.append(Self.line(text, size: 19, weight: .bold, after: 8))
      case .section(let text):
        all.append(Self.line(text, size: 13, weight: .bold, before: 10, after: 4))
      case .text(let text): all.append(Self.marked(text))
      case .item(let mark, let text): all.append(Self.marked(text, mark: mark))
      case .loss(let name, let place):
        let line = NSMutableAttributedString(
          attributedString: Self.line("☐\t\(name)", weight: .semibold, isItem: true, end: ""))
        line.append(Self.line(": \(place)", isItem: true))
        all.append(line)
      }
    }
    return all
  }

  /// A line of the page itself, which has strong words and names of files in it. What is filled in never goes this way.
  private static func marked(_ text: String, mark: String? = nil) -> NSAttributedString {
    let isItem = mark != nil
    let all = NSMutableAttributedString()
    if let mark { all.append(line("\(mark)\t", isItem: true, end: "")) }
    let parsed =
      (try? AttributedString(
        markdown: text, options: .init(interpretedSyntax: .inlineOnlyPreservingWhitespace)))
      ?? AttributedString(text)
    for run in parsed.runs {
      let isStrong = run.inlinePresentationIntent?.contains(.stronglyEmphasized) == true
      all.append(
        line(
          String(parsed[run.range].characters), weight: isStrong ? .semibold : .regular,
          isItem: isItem, end: ""))
    }
    all.append(line("", isItem: isItem))
    return all
  }

  private static func line(
    _ text: String, size: CGFloat = 10.5, weight: NSFont.Weight = .regular, before: CGFloat = 0,
    after: CGFloat = 5, isItem: Bool = false, end: String = "\n"
  ) -> NSAttributedString {
    let style = NSMutableParagraphStyle()
    (style.paragraphSpacingBefore, style.paragraphSpacing) = (before, after)
    style.lineSpacing = 1.5
    if isItem {
      style.headIndent = indent
      style.tabStops = [NSTextTab(textAlignment: .left, location: indent)]
    }
    return NSAttributedString(
      string: text + end,
      attributes: [
        .font: NSFont.systemFont(ofSize: size, weight: weight), .foregroundColor: NSColor.black,
        .paragraphStyle: style,
      ])
  }

  /// All of it in one column of this width. A break between two sheets never cuts a line.
  @MainActor func paper(width: CGFloat) -> NSTextView {
    let view = NSTextView(usingTextLayoutManager: false)
    view.appearance = NSAppearance(named: .aqua)
    (view.isEditable, view.isSelectable) = (false, false)
    view.backgroundColor = .white
    view.textContainerInset = .zero
    view.textContainer?.widthTracksTextView = true
    view.isVerticallyResizable = false
    view.setFrameSize(NSSize(width: width, height: 1))
    view.textStorage?.setAttributedString(written)
    if let layout = view.layoutManager, let container = view.textContainer {
      layout.ensureLayout(for: container)
      view.setFrameSize(
        NSSize(width: width, height: layout.usedRect(for: container).height.rounded(.up)))
    }
    view.setAccessibilityLabel("The page to print")
    return view
  }

  /// True when it went to a printer, and not into a file.
  @MainActor func putOnPaper() -> Bool {
    let info = NSPrintInfo()
    (info.leftMargin, info.rightMargin, info.topMargin, info.bottomMargin) = (54, 54, 54, 54)
    (info.isHorizontallyCentered, info.isVerticallyCentered) = (false, false)
    info.horizontalPagination = .fit
    let width = info.paperSize.width - info.leftMargin - info.rightMargin
    let operation = NSPrintOperation(view: paper(width: width), printInfo: info)
    // It stands in the list of jobs of this Mac.
    operation.jobTitle = "Xinu Bot"
    return operation.run() && operation.printInfo.jobDisposition == .spool
  }
}

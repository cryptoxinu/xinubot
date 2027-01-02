import CoreGraphics

@testable import XinuFeatures

/// A list like the system's: a row that was never drawn has the height of the others until it is, only what is in view is
/// laid out, and what changes is told in no promised order.
@MainActor final class FakeTalk: TalkScroller {
  struct Row {
    let id: String
    var height: CGFloat
    var guess: CGFloat = 100
    var isDrawn = false
    var isMoment = false
  }

  static let room: CGFloat = 700

  private(set) var rows: [Row]
  private(set) var y: CGFloat = 0
  lazy var inView = RowsInView(self)
  /// So many pages came in above.
  private var pages = 0
  /// Which of the two the list tells first.
  var tellsRowsFirst = false
  /// The most that one move is taken for.
  var most = CGFloat.infinity
  /// The rows that say where they lie although the list lays them out no more.
  var lingers = false
  var isHeld = true
  /// So far the reader goes on after the page was given to the list and before the list lays it out.
  var late: CGFloat = 0
  private var length: CGFloat = 0
  /// What the talk said last. Like the system, it says nothing while nothing has changed.
  private var told: (y: CGFloat, length: CGFloat)?
  /// The page of the last layout.
  private var laid: Int?
  private var said: [String: RowsInView.Span] = [:]

  init(_ rows: [Row]) { self.rows = rows }

  /// Without the lines of the days, which come and go.
  static func page(_ name: Int, _ heights: [CGFloat]) -> [Row] {
    heights.enumerated().map { Row(id: "\(name).\($0)", height: $1) }
  }

  func move(by way: CGFloat) {
    y = min(max(0, y + min(max(way, -most), most)), max(0, tall - Self.room))
  }

  private var heights: [CGFloat] { rows.map { $0.isDrawn ? $0.height : $0.guess } }
  private var tall: CGFloat { heights.reduce(0, +) }

  /// From the start of the rows to this one.
  func at(_ id: String) -> CGFloat {
    zip(rows, heights).prefix { $0.0.id != id }.reduce(0) { $0 + $1.1 }
  }
  /// Where the row stands on the screen.
  func top(_ id: String) -> CGFloat { at(id) - y }

  /// The row that is being read.
  var read: String {
    var end: CGFloat = 0
    for (row, height) in zip(rows, heights) {
      end += height
      if end > y, !row.isMoment { return row.id }
    }
    return rows[rows.count - 1].id
  }

  /// What was said before.
  func add(_ page: [Row]) {
    rows.insert(contentsOf: guessed(page), at: 0)
    pages += 1
  }
  /// What is said now.
  func append(_ new: [Row]) { rows += guessed(new) }

  private func guessed(_ new: [Row]) -> [Row] {
    let drawn = rows.filter(\.isDrawn).map(\.height)
    let guess = (drawn.reduce(0, +) / CGFloat(max(1, drawn.count))).rounded()
    return new.map { row in
      var row = row
      row.guess = guess
      return row
    }
  }
  func change(_ id: String, to height: CGFloat) {
    guard let index = rows.firstIndex(where: { $0.id == id }) else { return }
    rows[index].height = height
  }
  func drop(_ id: String) { rows.removeAll { $0.id == id } }

  /// As `ScrollViewReader` does it.
  func show(_ id: String) { for _ in 0..<4 { (y, _) = (at(id), draw()) } }

  /// The reader goes down by so much, and the list lays itself out until nothing changes.
  /// `isFinger`: false for the key Home and the like, which go there without one.
  func frame(by way: CGFloat = 0, isFinger: Bool = true) {
    inView.line.isMoved = isFinger && (way != 0 || late != 0)
    y = min(max(0, y + way), max(0, tall - Self.room))
    // The page is given to the list where the talk lies then, and no step of the reader falls into its layout.
    if laid != pages {
      inView.line.comes(pages)
      if late != 0 { goOn() }
    }
    for _ in 0..<12 {
      let before = (y, length)
      draw()
      tell()
      if before == (y, length) { return }
    }
  }

  /// A step in the layout of before. No row lies elsewhere in the talk, and the talk is as long as it was.
  private func goOn() {
    guard let laid else { return }
    y = min(max(0, y + late), max(0, length - Self.room))
    func tellRows() {
      for (id, span) in said.sorted(by: { $0.key < $1.key }) {
        said[id] = span.with(laid, at: span.at, y: y)
        inView.moved(id, to: span.with(laid, at: span.at, y: y))
      }
    }
    if tellsRowsFirst { tellRows() }
    told = (y, length)
    _ = inView.line.looked(page: laid, grew: 0, room: Self.room, inset: 0, isHeld: isHeld) {
      inView.inView(room: Self.room)
    }
    if !tellsRowsFirst { tellRows() }
  }

  @discardableResult private func draw() -> [Int] {
    var shown: [Int] = []
    let known = Set(rows.filter(\.isDrawn).map(\.id))
    for _ in 0..<rows.count {
      let heights = heights
      var top: CGFloat = 0
      shown = rows.indices.filter { index in
        defer { top += heights[index] }
        return top + heights[index] > y && top < y + Self.room
      }
      guard let new = shown.last(where: { !rows[$0].isDrawn }) else { break }
      let kept = shown.first { known.contains(rows[$0].id) }.map { rows[$0].id }
      let was = kept.map(at) ?? 0
      rows[new].isDrawn = true
      // Outside of a page the system keeps what is in view in its place.
      if let kept { y += at(kept) - was }
    }
    return shown
  }

  /// The words of the rows are of one layout. They arrive after the talk may have been moved because of it.
  private func tell() {
    let shown = Set(draw().map { rows[$0].id })
    let isPage = laid != pages
    laid = pages
    var words: [(id: String, span: RowsInView.Span)] = []
    if isPage {
      // As the Mac does it: each row says once more where it lay, with the new page. Then those that are out of view say
      // that they lie right below what was laid out.
      let old = said.sorted { $0.key < $1.key }
      for (id, span) in old { words.append((id, span.with(pages))) }
      for (id, span) in old where !shown.contains(id) {
        words.append((id, span.with(pages, at: y + 2 * Self.room, y: y)))
      }
    }
    for id in rows.map(\.id) where shown.contains(id) || (said[id] != nil && lingers) {
      let row = rows.first { $0.id == id }
      let place = shown.contains(id) ? at(id) : said[id]?.at ?? 0
      let span = RowsInView.Span(
        top: place - y, bottom: place - y + (row?.height ?? 0), at: place,
        stays: row?.isMoment != true, page: pages)
      if said[id] != span { words.append((id, span)) }
    }
    func tellRows() {
      for word in words {
        said[word.id] = word.span
        inView.moved(word.id, to: word.span)
      }
      for id in said.keys where !shown.contains(id) && !lingers {
        said[id] = nil
        inView.remove(id)
      }
    }
    if tellsRowsFirst { tellRows() }
    let grew = tall - length
    length = tall
    if told?.y != y || grew != 0 {
      told = (y, length)
      _ = inView.line.looked(
        page: pages, grew: grew, room: Self.room, inset: 0, isHeld: isHeld
      ) { inView.inView(room: Self.room) }
    }
    if !tellsRowsFirst { tellRows() }
  }
}

extension RowsInView.Span {
  fileprivate func with(_ page: Int) -> Self {
    var span = self
    span.page = page
    return span
  }
  fileprivate func with(_ page: Int, at place: CGFloat, y: CGFloat) -> Self {
    let top = place - y
    return Self(top: top, bottom: top + bottom - self.top, at: place, stays: stays, page: page)
  }
}

/// Goes where it is told and does nothing by itself.
@MainActor final class StillTalk: TalkScroller {
  var y: CGFloat
  /// The system can lay out the rows where the talk goes before the move is over.
  var laysOut: ((CGFloat) -> Void)?
  init(y: CGFloat = 0) { self.y = y }
  func move(by way: CGFloat) {
    y += way
    laysOut?(y)
  }
}

import CoreGraphics
import XinuProtocol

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
  var oldest: MessageId = "page 0"
  /// Which of the two the list tells first.
  var tellsRowsFirst = false
  /// The most that one move is taken for.
  var most = CGFloat.infinity
  /// The rows that say where they lie although the list lays them out no more.
  var lingers = false
  var isHeld = true
  private var length: CGFloat = 0
  /// What the talk said last. Like the system, it says nothing while nothing has changed.
  private var told: (y: CGFloat, length: CGFloat)?
  /// Where the row lay when the list last laid it out.
  private var laid: [String: CGFloat] = [:]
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

  func add(_ page: [Row], as name: MessageId) {
    let drawn = rows.filter(\.isDrawn).map(\.height)
    let guess = (drawn.reduce(0, +) / CGFloat(max(1, drawn.count))).rounded()
    rows.insert(
      contentsOf: page.map { row in
        var row = row
        row.guess = guess
        return row
      }, at: 0)
    oldest = name
  }
  func change(_ id: String, to height: CGFloat) {
    guard let index = rows.firstIndex(where: { $0.id == id }) else { return }
    rows[index].height = height
  }
  func drop(_ id: String) { rows.removeAll { $0.id == id } }

  /// As `ScrollViewReader` does it.
  func show(_ id: String) { for _ in 0..<4 { (y, _) = (at(id), draw()) } }

  /// The reader goes down by so much, and the list lays itself out until nothing changes.
  func frame(by way: CGFloat = 0) {
    y = min(max(0, y + way), max(0, tall - Self.room))
    for _ in 0..<12 {
      let before = (y, length)
      draw()
      tell()
      if before == (y, length) { return }
    }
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

  private func tell() {
    let shown = Set(draw().map { rows[$0].id })
    for id in shown { laid[id] = at(id) }
    func tellRows() {
      let y = y
      for (id, at) in laid.sorted(by: { $0.key < $1.key }) {
        guard shown.contains(id) || lingers else {
          (laid[id], said[id]) = (nil, nil)
          inView.remove(id)
          continue
        }
        let row = rows.first { $0.id == id }
        let span = RowsInView.Span(
          top: at - y, bottom: at - y + (row?.height ?? 0), at: at, stays: row?.isMoment != true,
          oldest: shown.contains(id) ? oldest : nil)
        guard said[id] != span else { continue }
        said[id] = span
        inView.moved(id, to: span)
      }
    }
    if tellsRowsFirst { tellRows() }
    let grew = tall - length
    length = tall
    if told?.y != y || grew != 0 {
      told = (y, length)
      _ = inView.line.looked(oldest: oldest, grew: grew, room: Self.room, isHeld: isHeld) {
        inView.inView(room: Self.room)
      }
    }
    if !tellsRowsFirst { tellRows() }
  }
}

/// Goes where it is told and does nothing by itself.
@MainActor final class StillTalk: TalkScroller {
  var y: CGFloat
  init(y: CGFloat = 0) { self.y = y }
  func move(by way: CGFloat) { y += way }
}

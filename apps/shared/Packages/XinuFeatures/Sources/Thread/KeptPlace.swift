import CoreGraphics

/// What moves the talk. It answers at once, so nobody has to guess whether a move was taken.
@MainActor protocol TalkScroller: AnyObject {
  /// How far the talk is scrolled. Only the difference between two of these means something.
  var y: CGFloat { get }
  /// Under a finger and in the middle of a swing too. Where the talk ends, it goes less far.
  func move(by way: CGFloat)
}

/// Keeps the line that is being read where it is while older messages come in above it.
///
/// One rule: as far as the rows that were in view go down within the talk since the page came, the scroll goes down since
/// then. It compares two places and adds up no steps, so it is all the same who moved the talk, in how many parts, and
/// what is told first. Outside of a page the system does this by itself, and nothing here acts.
@MainActor final class KeptPlace {
  private let scroller: any TalkScroller
  /// How the rows in view lay before the page. Each word of a row says with which page it was laid out.
  private var before: [String: RowsInView.Span] = [:]
  /// What these rows said with the page.
  private var since: [String: RowsInView.Span] = [:]
  /// Where the talk lay when the page came, and how far it was moved since by others than the reader.
  private var start: CGFloat = 0
  private var moved: CGFloat = 0
  /// Where the talk lay before a page that is on its way was laid out. The list moves the talk by itself while it lays out
  /// rows that nobody has drawn yet, and afterwards nobody could tell that from a step of the reader.
  private var coming: (page: Int, y: CGFloat)?
  /// The number of the last page. A new message at the end is none.
  private var page: Int?
  /// The page is among the rows, and the length of the talk does not show it yet.
  private var isDue = false
  /// The rows have said where they lie with the page, and the talk has not told of it yet.
  private var isTold = false
  private var isHolding = false
  /// The talk went as far as its length says, which is a guess: rows that were never drawn have the height of others.
  /// None of the rows in view was drawn there and said how far it really was.
  private(set) var waits = false
  /// The talk goes to a row by its name, however far that is.
  private var isSought = false
  /// The height of what is in view, and what the header covers above it.
  private var room: CGFloat = 0
  private var inset: CGFloat = 0
  /// Where the talk lay before the last move from here.
  private var left: CGFloat = 0
  private var isMoving = false
  /// How many moves follow from what the rows said in the middle of the one before.
  private var chain = 0
  /// What the scroll did not take of the last move.
  private var rest: CGFloat = 0
  /// What the scroll took of the move for the page, and how often that was made again.
  private var taken: CGFloat = 0
  private var again = 0
  /// A row lies elsewhere in the talk than at the last look.
  private var hasNews = false
  /// The rows stand where they stood before the page.
  private var hasLanded = false
  /// So often the talk is set right after that while nobody moves it. What is measured later is left to the system.
  private static let most = 3
  private var repairs = 0
  /// The talk is under a finger that goes, or runs on from that. Once the page is in its place this is a scroll like any
  /// other, and whoever set the talk right then would take the reader's steps back.
  var isMoved = false { didSet { if isMoved { wasSwung = true } } }
  /// A finger has moved the talk since the page came, or its swing ran on into it. One that had ended by then can undo no
  /// move for this page.
  private var wasSwung = false

  init(_ scroller: any TalkScroller) { self.scroller = scroller }

  /// For whoever takes the talk elsewhere.
  func letGo() {
    (before, since) = ([:], [:])
    (isDue, isTold, isHolding, waits, isSought) = (false, false, false, false, false)
    (hasNews, rest, coming) = (false, 0, nil)
    wasSwung = isMoved
  }

  /// The page is in its place. What the rows said last is how they lie now.
  private func release() { (isHolding, before, since) = (false, since, [:]) }

  /// Older messages are about to be given to the list.
  func comes(_ page: Int) {
    guard coming == nil else { return }
    // The page before is in its place, and nobody has scrolled since. A step in this very frame is the reader's.
    if isHolding, hasLanded, !isDue, !hasNews { release() }
    // The last move from here was for another layout, and no word of this one is measured against it.
    (coming, left) = ((page, scroller.y), .infinity)
  }

  /// From here on the rows that were in view are held where they stood.
  private func begin() {
    (isDue, isTold, hasLanded, repairs) = (false, false, false, 0)
    (taken, again, wasSwung) = (0, 0, isMoved)
    // One that is still held goes on from where it began: both places are of the same moment.
    if !isHolding {
      (isHolding, start) = (true, coming?.y ?? scroller.y)
      (left, moved) = (start, scroller.y - start)
    }
    coming = nil
  }

  /// A row says where it lies now.
  func heard(_ id: String, _ span: RowsInView.Span) {
    guard isHolding || isDue || span.page != page else {
      before[id] = span.isInView(room) ? span : nil
      return
    }
    guard let old = before[id] else { return }
    guard isTrue(span) else { return }
    let isOther = abs(span.at - (since[id] ?? old).at) >= 0.5
    if isDue || span.page != page {
      // A page is above every row of before. One that has not gone down says where it lay without the page.
      guard isOther else { return }
      if !isTold { (isTold, hasLanded, repairs) = (true, false, 0) }
      // The talk has looked already and did not grow, as when the rows of the page are lower than they were taken for.
      if isDue, !isHolding { begin() }
    }
    if isOther { hasNews = true }
    since[id] = span
    guard isHolding else { return }
    waits = false
    catchUp()
  }

  /// A row that is out of view lies anywhere: the list lays it out no more. And right after a page each row says once more
  /// where it lay before. Such a word was laid out where the talk was before the last move, and not where it is now.
  private func isTrue(_ span: RowsInView.Span) -> Bool {
    let laid = span.at - span.top - inset
    let off = abs(laid - scroller.y)
    return span.isInView(room) && off < room && off <= abs(laid - left)
  }

  /// The whole talk has another length or lies elsewhere. True when a row has to be waited for from now on.
  func looked(
    page new: Int, grew: CGFloat, room: CGFloat, inset: CGFloat, isHeld: Bool,
    inView: () -> [String: RowsInView.Span]
  ) -> Bool {
    (self.room, self.inset) = (room, inset)
    if let page, new != page { isDue = true }
    page = new
    if !isDue, let coming, coming.page <= new { self.coming = nil }
    // The page is not laid out yet, so this was no move of the list for it.
    if let coming, coming.page > new, grew == 0 { self.coming?.y = scroller.y }
    guard isHeld else {
      letGo()
      return false
    }
    if isDue, grew >= 1 || isTold {
      let (wasTold, isFirst, from) = (isTold, !waits, coming?.y ?? scroller.y)
      begin()
      // The rows may have told of the page before the talk did.
      if isFirst, wasTold {
        catchUp()
        return false
      }
      if before.isEmpty { before = inView() }
      waits = !before.isEmpty
      since = [:]
      move(by: from + grew - scroller.y, from: from)
      return isFirst && waits
    }
    if movesAgain() { return false }
    if waits {
      if abs(rest) >= 1 { move(by: rest) }
      return false
    }
    if isHolding, hasNews || grew != 0 || abs(rest) >= 1 {
      if hasLeft {
        letGo()
      } else if hasNews {
        catchUp()
      } else if abs(rest) >= 1 {
        move(by: rest)
      }
      // Else the rows have not said yet where they lie in this layout, and what they said before no longer counts.
      return false
    }
    // The talk moved and nothing in it did. That was the reader, and the page is in its place.
    (isHolding, hasNews) = (false, false)
    isSought = false
    (before, since) = (inView(), [:])
    return false
  }

  /// The row to look for, when the guess was off by more than a window and none was drawn where the talk went. Nil when
  /// one was, when the talk has only now gone there, or when the reader has gone elsewhere since.
  func missing() -> String? {
    guard waits, !movesAgain() else { return nil }
    guard !hasLeft else {
      letGo()
      return nil
    }
    isSought = true
    return before.min { $0.value.top < $1.value.top }?.key
  }

  /// The uppermost row that said something counts. One below it can also have gone down for the sake of a row in view.
  private var owed: CGFloat {
    guard isHolding else { return 0 }
    return since.keys.compactMap { id in before[id].map { (id, $0) } }.min { $0.1.top < $1.1.top }
      .flatMap { id, old in since[id].map { $0.at - old.at - (scroller.y - start) } } ?? 0
  }

  /// The key Home, or a tap at the top of the phone. Nothing that is laid out anew moves the talk by a whole window.
  private var hasLeft: Bool { !isSought && abs(scroller.y - start - moved) >= room }

  /// While a swing runs on, the system can set the talk by its own count, which knows nothing of the move for the page.
  /// Then the talk lies where it lay without that move, and the reader would be a whole page further up. True when the
  /// move was made once more. At the very top it was the reader who went there, and so it was wherever no finger has
  /// moved the talk: after the key Home the list measures the rows up there and can shift a little off the top.
  private func movesAgain() -> Bool {
    guard wasSwung, isHolding, !isMoving, hasLeft, again < Self.most, scroller.y + inset >= 1
    else { return false }
    let step = scroller.y - start - (moved - taken)
    guard abs(step) < room else { return false }
    again += 1
    // What the reader went meanwhile stays theirs.
    start += step
    moved -= taken
    move(by: taken)
    return true
  }

  private func catchUp() {
    // In the middle of a move the talk is already there, and the move is not counted yet. What is new waits until it is.
    guard !isMoving else { return }
    if isHolding, hasLeft {
      if !movesAgain() { letGo() }
      return
    }
    hasNews = false
    let owed = owed
    guard abs(owed) >= 0.5 else {
      if !since.isEmpty { hasLanded = true }
      return
    }
    if hasLanded {
      repairs += 1
      if isMoved || repairs > Self.most { return release() }
    }
    move(by: owed)
  }

  private func move(by way: CGFloat, from: CGFloat? = nil) {
    let y = scroller.y
    // The list lays out the rows where the talk goes, and they can say so before the move is counted.
    isMoving = true
    left = from ?? y
    scroller.move(by: way)
    isMoving = false
    moved += scroller.y - y
    if abs(scroller.y - y) >= room { taken = scroller.y - y }
    // Where the talk ends, it takes nothing more.
    rest = abs(scroller.y - y) < 0.5 ? 0 : way - (scroller.y - y)
    // At once, for the next look could take the place where the talk is now for the reader's. A list that says something
    // else after each move is asked again at the next look.
    guard hasNews, chain < Self.most else { return }
    chain += 1
    defer { chain -= 1 }
    catchUp()
  }
}

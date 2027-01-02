import Foundation
import XinuProtocol

/// Where the things of a board, a plan and a tree stand after a finger has moved them. The order lies in the state as
/// one list of ids, and `arrange.ts` of the host reads it in the same way.
///
/// A thing that the order does not name stays where the bot put it, and an id that is gone is passed over.
extension Rules {
  private static let mark = ":"

  /// The entry after which the things stand in this lane, until the next one.
  private static func mark(of lane: Lane, _ index: Int) -> String {
    mark + (lane.id ?? String(index))
  }

  /// The places of each id, first to last: two things may have one name.
  private struct Places {
    private var places: [String: [Int]] = [:]

    init(_ ids: [String]) {
      for (i, id) in ids.enumerated().reversed() { places[id, default: []].append(i) }
    }

    mutating func next(_ id: String) -> Int? { places[id]?.popLast() }
  }

  /// For each place the one that stands there now. Those that are named share the places that they had.
  private static func refilled(_ ids: [String], _ order: [String]) -> [Int] {
    var places = Places(ids)
    let named = order.compactMap { places.next($0) }
    var now = Array(ids.indices)
    for (at, one) in Swift.zip(named.sorted(), named) { now[at] = one }
    return now
  }

  private static func order(_ state: KitState, _ block: BlockId) -> [String]? {
    guard case .array(let list)? = state[key(block, .order)] else { return nil }
    return list.compactMap(\.text)
  }

  /// The view as a finger has arranged it. Lists and tables have their order from `standing`.
  static func arranged(_ view: KitView, _ state: KitState) -> KitView {
    var view = view
    view.blocks = view.blocks.map { block in
      guard let order = order(state, block.id) else { return block }
      switch block {
      case .board(let board): return .board(arranged(board, order))
      case .drawing(let drawing): return .drawing(arranged(drawing, order))
      case .tree(let tree) where tree.kind != .cup: return .tree(arranged(tree, order))
      default: return block
      }
    }
    return view
  }

  private static func arranged(_ board: BoardBlock, _ order: [String]) -> BoardBlock {
    let all = board.lanes.enumerated().flatMap { home, lane in
      lane.tokens.map { (token: $0, home: home) }
    }
    let ids = all.map { $0.token.id ?? $0.token.title }
    let marks = Dictionary(
      board.lanes.enumerated().map { (mark(of: $1, $0), $0) }
    ) { first, _ in first }
    var board = board
    guard order.contains(where: { marks[$0] != nil }) else {
      // Shuffled: every lane keeps as many as it had.
      let now = refilled(ids, order)
      var at = 0
      for lane in board.lanes.indices {
        for place in board.lanes[lane].tokens.indices {
          board.lanes[lane].tokens[place] = all[now[at]].token
          at += 1
        }
      }
      return board
    }
    var places = Places(ids)
    var lanes = [[Token]](repeating: [], count: board.lanes.count)
    var put = Set<Int>()
    // What stands after a lane that is gone goes home.
    var lane: Int?
    for id in order {
      if let found = marks[id] {
        lane = found
      } else if let at = places.next(id) {
        put.insert(at)
        lanes[lane ?? all[at].home].append(all[at].token)
      } else if id.hasPrefix(mark) {
        lane = nil
      }
    }
    for (i, one) in all.enumerated() where !put.contains(i) { lanes[one.home].append(one.token) }
    for lane in board.lanes.indices { board.lanes[lane].tokens = lanes[lane] }
    return board
  }

  /// The seats stay, and who sits on them changes.
  private static func arranged(_ drawing: DrawingBlock, _ order: [String]) -> DrawingBlock {
    let places = drawing.shapes.indices.filter { drawing.shapes[$0].kind == .seat }
    let seats = places.map { drawing.shapes[$0] }
    let now = refilled(seats.map { $0.id ?? $0.title ?? "" }, order)
    var drawing = drawing
    for (place, one) in Swift.zip(places, now) {
      drawing.shapes[place].id = seats[one].id
      drawing.shapes[place].title = seats[one].title
      drawing.shapes[place].pick = seats[one].pick
    }
    return drawing
  }

  /// The lines of the tree stay, and what stands in its boxes changes. Who won a match is a fact and not moved.
  private static func arranged(_ tree: TreeBlock, _ order: [String]) -> TreeBlock {
    let ids = tree.nodes.map(\.id)
    let now = refilled(ids, order)
    let names = Dictionary(Swift.zip(ids, now.map { ids[$0] })) { first, _ in first }
    var after = tree
    for (place, one) in now.enumerated() {
      var node = tree.nodes[one]
      node.to = tree.nodes[place].to.map { names[$0] ?? $0 }
      node.round = tree.nodes[place].round
      after.nodes[place] = node
    }
    return after
  }

  // MARK: What a finger makes of it

  /// The order that puts a thing of a board into a lane, before the one that stands at `place` there. Counted without
  /// the thing itself, so that it may be put after the last one. `board` is as it stands now.
  static func moved(_ token: String, in board: BoardBlock, to lane: Int, at place: Int) -> [String]
  {
    var lanes = board.lanes.map { $0.tokens.map { $0.id ?? $0.title } }
    guard lanes.indices.contains(lane),
      let from = lanes.firstIndex(where: { $0.contains(token) }),
      let at = lanes[from].firstIndex(of: token)
    else { return boardOrder(board, lanes) }
    lanes[from].remove(at: at)
    lanes[lane].insert(token, at: min(max(place, 0), lanes[lane].count))
    return boardOrder(board, lanes)
  }

  private static func boardOrder(_ board: BoardBlock, _ lanes: [[String]]) -> [String] {
    Swift.zip(board.lanes.enumerated(), lanes).flatMap { lane, tokens in
      [mark(of: lane.element, lane.offset)] + tokens
    }
  }

  /// The order of these ids after two of them have changed places.
  static func swapped(_ ids: [String], _ one: Int, _ other: Int) -> [String] {
    guard ids.indices.contains(one), ids.indices.contains(other) else { return ids }
    var ids = ids
    ids.swapAt(one, other)
    return ids
  }
}

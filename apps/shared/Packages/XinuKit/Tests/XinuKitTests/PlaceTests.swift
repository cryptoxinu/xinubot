import CoreGraphics
import Foundation
import Look
import Testing
import XinuProtocol

@testable import XinuKit

/// Where the things of a board, a plan, a tree and a map stand, and where one lands that a finger lets go.
@MainActor @Suite struct PlaceTests {
  // MARK: Board

  /// Two lanes: three things in one line, and one thing below.
  private let places = BoardPlaces(
    lanes: [
      0: CGRect(x: 0, y: 0, width: 300, height: 60), 1: CGRect(x: 0, y: 60, width: 300, height: 60),
    ],
    things: [
      0: CGRect(x: 0, y: 12, width: 80, height: 36), 1: CGRect(x: 90, y: 12, width: 80, height: 36),
      2: CGRect(x: 180, y: 12, width: 80, height: 36),
      3: CGRect(x: 0, y: 72, width: 80, height: 36),
    ])
  private let held = [[0, 1, 2], [3]]

  @Test func aThingLandsWhereItIsLetGo() throws {
    func land(_ thing: Int, _ x: CGFloat, _ y: CGFloat, isRightToLeft: Bool = false) -> [Int]? {
      places.landing(
        of: thing, moved: CGSize(width: x, height: y), among: held, isRightToLeft: isRightToLeft
      ).map { [$0.lane, $0.at] }
    }
    #expect(land(0, 0, 0) == [0, 0], "it was not moved")
    #expect(land(0, 100, 0) == [0, 1], "after the second one")
    #expect(land(2, -200, 0) == [0, 0])
    #expect(land(1, 100, 60) == [1, 1], "behind the one that is there")
    #expect(land(1, -120, 60) == [1, 0])
    #expect(land(3, 0, 900) == [1, 0], "below all lanes is the last one")
    #expect(land(1, 100, 60, isRightToLeft: true) == [1, 0])
    #expect(land(9, 0, 0) == nil)
  }

  @Test func aCardShowsAPartOfALargeBoard() {
    func board(_ counts: [Int]) -> BoardBlock {
      BoardBlock(
        id: "b",
        lanes: counts.map { Lane(title: "L", tokens: (0..<$0).map { Token(title: "\($0)") }) })
    }
    let large = board([9, 7, 6, 0, 2])
    #expect(BoardCut(large, in: .card).seen == [6, 7, 6, 0], "a line for one thing saves nothing")
    #expect(BoardCut(large, in: .card).hidden == 5)
    #expect(BoardCut(large, in: .page).seen == [9, 7, 6, 0, 2])
    #expect(BoardCut(large, in: .page).hidden == 0)
  }

  // MARK: Plan

  private func room(_ width: CGFloat) throws -> DrawingPlan {
    guard case .drawing(let block)? = Drawn.id(5).view.block("room") else {
      throw CancellationError()
    }
    return DrawingPlan(block.shapes, width: width)
  }

  @Test(arguments: [280.0, 302, 353, 520]) func seatsAreLargeEnoughAndNeverTouch(width: Double)
    throws
  {
    let plan = try room(width)
    #expect(plan.radius * 2 >= Size.target)
    for (place, one) in plan.seats.enumerated() {
      for other in plan.seats.dropFirst(place + 1) {
        let away = hypot(one.centre.x - other.centre.x, one.centre.y - other.centre.y)
        #expect(away >= plan.radius * 2, "\(one.title ?? "") and \(other.title ?? "")")
      }
      #expect(CGRect(origin: .zero, size: plan.size).contains(one.centre))
    }
    #expect(plan.seats.map(\.title).prefix(3) == ["Ilse", "Kim", "Noor"])
    #expect(plan.seats.map(\.isNameAbove).prefix(3) == [true, true, true])
    #expect(!plan.seats[4].isNameAbove && plan.seats[5].isOwn && plan.seats[1].isPick)
  }

  @Test func oneSeatChangesPlacesWithTheOneItIsCarriedTo() throws {
    let plan = try room(353)
    let (ilse, noor) = (plan.seats[0].centre, plan.seats[2].centre)
    #expect(plan.landing(of: 0, moved: CGSize(width: noor.x - ilse.x, height: 0)) == 2)
    #expect(plan.landing(of: 0, moved: .zero) == nil)
    #expect(plan.landing(of: 0, moved: CGSize(width: 0, height: 900)) == nil)
    #expect(plan.neighbours(of: 0, most: 1) == [1])
  }

  // MARK: Tree

  private func tree(_ kind: TreeBlock.Kind, _ links: [(String, String?)]) -> TreeBlock {
    TreeBlock(id: "t", kind: kind, nodes: links.map { TreeNode(id: $0, title: $0, to: $1) })
  }

  private func plan(_ block: TreeBlock, _ width: CGFloat = 353, isShort: Bool = false) -> TreePlan {
    TreePlan(block, width: width, letter: 1, isShort: isShort)
  }

  @Test func treeRowsSwapOnlyWhatIsShownAndKeepTheOtherNodes() throws {
    var block = tree(.family, [("a", nil), ("b", "a"), ("c", "a"), ("d", "b")])
    let model = KitModel(KitView(id: "v", rev: 1, title: "Family", blocks: [.tree(block)]))
    let list = block.plain
    let rows = [3, 1].map { ListRowWords(list.rows[$0], in: list, number: $0 + 1, Drawn.clock) }
    let swaps = TreeSwaps(block, rows: [rows])
    let from = try #require(swaps.place(of: rows[0]))
    let to = try #require(swaps.others(from).first)
    #expect(swaps.others(from) == [1])
    swaps.swap(from, to, in: model, reduceMotion: true)
    guard case .tree(let moved)? = model.view.block("t") else { throw CancellationError() }
    #expect(moved.nodes.map(\.id) == ["a", "d", "c", "b"])
    #expect(moved.nodes[3].to == "d" && model.canPutBack("t"))
    model.putBack("t")
    #expect(model.view.block("t") == .tree(block) && !model.canPutBack("t"))
    #expect(!TreeSwaps(block, rows: [[rows[0]]]).canMove)
    block.kind = .cup
    #expect(TreeSwaps(block, rows: [rows]).others(0).isEmpty)
  }

  @Test func aCupRunsToItsFinal() throws {
    let cup = Drawn.all.lazy.compactMap { $0.view.block("cup") }.first
    guard case .tree(let block)? = cup else { return #expect(Bool(false)) }
    for width in [280.0, 353, 620] {
      let plan = plan(block, width)
      #expect(plan.boxes.count == 7 && plan.links.count == 6)
      #expect(plan.links.count(where: \.isDecided) == 5)
      for (place, one) in plan.boxes.enumerated() {
        for other in plan.boxes.dropFirst(place + 1) {
          #expect(!one.frame.intersects(other.frame))
        }
      }
      #expect(Set(plan.boxes.compactMap(\.round)).count == 3)
      let final = try #require(plan.boxes.first { block.nodes[$0.node].id == "f" })
      #expect(plan.boxes.allSatisfy { $0.frame.minX <= final.frame.minX })
    }
  }

  /// A bot may send who leads to whom in a ring. It is drawn all the same, once.
  @Test func aRingHasAnEnd() {
    for links in [
      [("a", "b"), ("b", "c"), ("c", "a")], [("a", "a")], [("a", "gone"), ("b", "a")],
    ] as [[(String, String?)]] {
      for kind in [TreeBlock.Kind.cup, .family, .chain] {
        let plan = plan(tree(kind, links))
        #expect(plan.boxes.count == links.count)
        #expect(plan.links.count == links.count - 1)
      }
    }
  }

  @Test func aChainGoesDown() {
    let chain = tree(.chain, (0..<9).map { ("\($0)", $0 < 8 ? "\($0 + 1)" : nil) })
    let whole = plan(chain)
    #expect(whole.isUpright && whole.boxes.map(\.node) == Array(0..<9))
    #expect(whole.boxes.allSatisfy { $0.frame.minX == 0 })
    let short = plan(chain, isShort: true)
    #expect(short.boxes.map(\.node) == [0, 1, 2, 3] && short.hidden == 5)
    #expect(!plan(tree(.chain, [("a", "c"), ("b", "c"), ("c", nil)])).isUpright)
  }

  @Test func aCardShowsTheLastRounds() {
    let links = (0..<15).map { ("\($0)", $0 == 0 ? nil : "\(($0 - 1) / 2)") }
    let short = plan(tree(.cup, links), isShort: true)
    #expect(Set(short.boxes.map(\.node)) == Set(0..<7) && short.hidden == 8)
    #expect(plan(tree(.cup, links)).boxes.count == 15)
  }

  // MARK: Map

  private func map(_ spots: [(Double, Double)], names: [String]? = nil) -> MapBlock {
    MapBlock(
      id: "m",
      stops: spots.enumerated().map { place, spot in
        Stop(title: names?[place] ?? "Stop \(place)", lat: spot.0, lon: spot.1)
      }, route: true)
  }

  @Test func everyStopIsOnTheMap() throws {
    guard case .map(let lisbon)? = Drawn.id(4).view.block("map") else { throw CancellationError() }
    let maps = [
      lisbon, map([(0, 0), (0, 0)]), map([(89.9, 0), (-89.9, 10)]), map([(1, 1), (1.000_01, 1)]),
      map((0..<25).map { (Double($0 % 5) / 100, Double($0 / 5) / 100) }),
    ]
    for block in maps {
      for size in [CGSize(width: 280, height: 132), CGSize(width: 940, height: 190)] {
        let plan = MapPlan(block, in: size)
        let whole = CGRect(origin: .zero, size: size)
        #expect(plan.marks.count == block.stops.count)
        #expect(plan.marks.allSatisfy { whole.contains($0.point) })
        #expect(plan.world.width > 0 && plan.world.width.isFinite)
        let labels = plan.marks.compactMap(\.label?.frame)
        #expect(labels.allSatisfy(whole.contains))
        for (place, one) in labels.enumerated() {
          #expect(!labels.dropFirst(place + 1).contains(where: one.intersects))
        }
      }
    }
    let plan = MapPlan(lisbon, in: CGSize(width: 334, height: 132))
    #expect(plan.marks[1].label != nil, "where things are now is always named")
    // North is up, and east is at the right.
    #expect(plan.marks[0].point.y < plan.marks[4].point.y)
    #expect(plan.marks[0].point.x > plan.marks[4].point.x)
  }

  /// From one side of the line where the days change to the other it is not once around the world.
  @Test func aTripOverTheDateLineIsShort() {
    let plan = MapPlan(map([(35, 179), (35, -179)]), in: CGSize(width: 300, height: 176))
    #expect(plan.world.width < 0.05)
    #expect(plan.marks[0].point.x < plan.marks[1].point.x)
  }

  @Test func thePlacesOfAStrangerGoNowhereUnasked() {
    var view = Drawn.id(4).view
    #expect(MapPlan.fetchesUnasked(view))
    view.fixed = [FixedNote(kind: .untrusted, text: "Not checked")]
    #expect(!MapPlan.fetchesUnasked(view))
  }

  @Test func theWayGoesThroughEveryStop() {
    let points = [(10.0, 10.0), (12, 11), (200, 40), (60, 100)].map { CGPoint(x: $0, y: $1) }
    let line = MapPlan.softened(points)
    for point in points {
      #expect(line.contains { hypot($0.x - point.x, $0.y - point.y) < 0.001 })
    }
    #expect(MapPlan.softened(Array(points.prefix(2))).count == 2)
    #expect(line.allSatisfy { $0.x > -20 && $0.x < 230 && $0.y > -20 && $0.y < 130 })
  }

  // MARK: The way back

  @Test func whatWasMovedCanBePutBack() throws {
    let model = Drawn.id(6).model()
    func lanes() throws -> [[String]] {
      guard case .board(let board)? = model.view.block("tiers") else { throw CancellationError() }
      return board.lanes.map { $0.tokens.map(\.title) }
    }
    guard case .board(let board)? = model.view.block("tiers") else { throw CancellationError() }
    let before = try lanes()
    #expect(!model.canPutBack("tiers"))
    model.arrange("tiers", as: Rules.moved("lupa", in: board, to: 3, at: 0))
    #expect(try lanes()[3] == ["Lupa", "Pronto 24"] && lanes()[0] == ["Forno Example"])
    #expect(model.canPutBack("tiers"))
    model.putBack("tiers")
    #expect(try lanes() == before && !model.canPutBack("tiers"))
  }

  /// The bot checked the wishes for the seats that it sent, and nobody has checked them for another order.
  @Test func aWishIsNotSaidToHoldOnceSomebodyWasMoved() throws {
    let model = Drawn.id(5).model()
    guard case .choice(let wishes)? = model.view.block("wishes"),
      case .drawing(let room)? = model.view.block("room")
    else { throw CancellationError() }
    func said() -> Set<String> {
      let isChecked = model.stillAsChecked(wishes)
      return Set((wishes.options ?? []).map { KitOption($0, isChecked: isChecked).said })
    }
    let seats = room.shapes.filter { $0.kind == .seat }.compactMap(\.id)
    #expect(said() == [KitWords.holds])
    model.arrange("room", as: Rules.swapped(seats, 1, 3))
    #expect(said() == [KitWords.unchecked])
    model.arrange("room", as: seats)
    #expect(said() == [KitWords.holds], "each sits where the bot put them")
  }
}

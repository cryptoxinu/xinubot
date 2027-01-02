import Foundation
import Testing
import XinuProtocol

@testable import XinuKit

/// A file of the repository, shared with the tests in TypeScript.
func shared<T: Decodable>(_ path: String, as type: T.Type = T.self) throws -> T {
  var root = URL(filePath: #filePath)
  for _ in 0..<7 { root.deleteLastPathComponent() }
  return try JSONDecoder().decode(T.self, from: Data(contentsOf: root.appending(path: path)))
}

func json(_ value: some Encodable) throws -> JSONValue {
  try JSONDecoder().decode(JSONValue.self, from: JSONEncoder().encode(value))
}

/// One of the drawn views, by the first characters of its file.
func drawn(_ start: String) throws -> KitView {
  struct Fixture: Decodable { let view: KitView }
  var root = URL(filePath: #filePath)
  for _ in 0..<7 { root.deleteLastPathComponent() }
  let folder = root.appending(path: "tools/fixtures/views")
  let files = try FileManager.default.contentsOfDirectory(atPath: folder.path())
  let file = try #require(files.first { $0.hasPrefix(start) })
  return try JSONDecoder().decode(
    Fixture.self, from: Data(contentsOf: folder.appending(path: file))
  ).view
}

private struct Vectors: Decodable {
  struct AmountCase: Decodable {
    let text: String
    let n: Double?
    let unit: String?
  }
  struct MomentCase: Decodable {
    struct Parts: Decodable {
      let day: Int?
      let minute: Int?
      let offset: Int?
    }
    let text: String
    let `is`: Parts?
  }
  struct OrderCase: Decodable {
    let labels: [String]
    let `is`: [Int]?
  }
  struct TextCase: Decodable {
    let text: String
    let `is`: String
  }
  struct SayCase: Decodable {
    let n: Double
    let unit: String
    let decimals: Int?
    let `is`: String
  }
  struct SpanCase: Decodable {
    let minutes: Double
    let `is`: String
  }
  struct AgeCase: Decodable {
    let now: Millis
    let asOf: Millis
    let `is`: String
  }
  struct DeriveCase: Decodable {
    struct Fault: Decodable {
      let path: String
      let code: String
    }
    let name: String
    let view: KitView
    let state: KitState
    let today: String?
    let out: JSONValue
    let faults: [Fault]
    let said: [String: String]
    /// How many rows a number does not hold, in words, where there are any.
    let missing: [String: String]
    /// What each sum inside a row lacks, by "block.row.column".
    let lacks: [String: String]
    /// What a filter leaves out unjudged, by block.
    let unshown: [String: String]
  }
  struct SortCase: Decodable {
    let rows: [KitRow]
    let by: String
    let `is`: [Int]
  }
  struct ShuffleCase: Decodable {
    let seed: Int
    let ids: [String]
    let `is`: [String]
  }
  struct WordCase: Decodable {
    let value: Double
    let `is`: String
  }
  struct TintCase: Decodable {
    let value: Double?
    let max: Double
    let `is`: Int
  }
  struct FirstCase: Decodable {
    let x: [String]
    let span: String
    let `is`: Int
  }
  struct ThinCase: Decodable {
    let values: [Double?]
    let max: Int
    let `is`: [Int]
  }
  struct QuizStep: Decodable {
    let option: Int
    let shown: Quiz
    let after: Quiz
    let state: KitState
  }
  struct HeldCase: Decodable {
    let view: String
    let block: String
    let value: JSONValue
    let `is`: JSONValue
  }
  struct ChosenCase: Decodable {
    let state: KitState
    let option: String
    let `is`: KitState
  }
  struct TapCase: Decodable {
    let name: String
    let view: String
    let state: KitState
    let op: LocalOp
    let seed: Int
    let `is`: KitState
  }
  struct CardCase: Decodable {
    struct Cut: Decodable {
      let block: String
      let groups: [CutGroup]
    }
    let view: String
    let state: KitState
    let now: String?
    let blocks: [String]
    let cuts: [Cut]
  }

  struct Totals: Decodable {
    struct Case: Decodable {
      let state: KitState
      let rows: [Int]
      let groups: [CutGroup]
      let unshown: String
    }
    let view: KitView
    let cases: [Case]
  }

  let amounts: [AmountCase]
  let orders: [OrderCase]
  let moments: [MomentCase]
  let clocks: [TextCase]
  let says: [SayCase]
  let spans: [SpanCase]
  let ages: [AgeCase]
  let derived: [DeriveCase]
  let sorts: [SortCase]
  let shuffles: [ShuffleCase]
  let words: [WordCase]
  let tints: [TintCase]
  let firsts: [FirstCase]
  let thinned: ThinCase
  let quiz: [QuizStep]
  let held: [HeldCase]
  let chosen: [ChosenCase]
  let taps: [TapCase]
  let cards: [CardCase]
  let totals: [Totals]
}

/// The app gives the same answers as the host, from the one file that both read.
@Suite("view.derive")
struct VectorTests {
  private let vectors: Vectors

  init() throws { vectors = try shared("proto/vectors/views-v1.json") }

  @Test("numbers and times are read and said as on the host")
  func numbers() {
    for c in vectors.amounts {
      let amount = Amount(.string(c.text))
      #expect(amount?.n == c.n && amount?.unit == c.unit, "\(c.text)")
    }
    for c in vectors.orders {
      #expect(Order.places(c.labels) == c.is, "\(c.labels)")
    }
    for c in vectors.moments {
      let moment = Moment(c.text)
      #expect((moment == nil) == (c.is == nil), "\(c.text)")
      #expect(
        moment?.day == c.is?.day && moment?.minute == c.is?.minute
          && moment?.offset == c.is?.offset, "\(c.text)")
    }
    for c in vectors.clocks { #expect(Rules.clock(c.text) == c.is) }
    for c in vectors.says {
      #expect(Rules.sayAmount(c.n, unit: c.unit, decimals: c.decimals) == c.is)
    }
    for c in vectors.spans { #expect(Rules.saySpan(c.minutes) == c.is) }
    for c in vectors.ages { #expect(Rules.sayAge(now: c.now, asOf: c.asOf) == c.is) }
  }

  @Test("every value of a view is worked out as on the host")
  func derive() throws {
    #expect(vectors.derived.count > 40)
    for c in vectors.derived {
      let (view, faults) = Rules.derive(c.view, state: c.state, today: c.today)
      #expect(try json(view) == c.out, "\(c.name)")
      #expect(
        faults.map(\.path) == c.faults.map(\.path)
          && faults.map(\.code.rawValue) == c.faults.map(\.code), "\(c.name)")
      for case .stat(let stat) in view.blocks {
        #expect(
          Rules.say(stat.value, unit: stat.unit ?? "") == c.said[stat.id], "\(c.name) \(stat.id)")
        #expect(
          Rules.sayMissing(stat.value, in: view) == c.missing[stat.id] ?? "", "\(c.name) \(stat.id)"
        )
      }
      var lacks: [String: String] = [:]
      for case .table(let table) in view.blocks {
        for (i, row) in table.rows.enumerated() {
          for column in table.columns {
            lacks["\(table.id).\(i).\(column.key)"] = Rules.sayLack(table, row.cells, [column.key])
          }
        }
      }
      #expect(lacks == c.lacks, "\(c.name)")
      for block in view.blocks {
        #expect(
          Rules.sayUnshown(view, block, state: c.state) == c.unshown[block.id],
          "\(c.name) \(block.id)")
      }
    }
  }

  @Test("a large table of amounts written as text is worked out while a finger moves")
  func largeTable() throws {
    let cells = (0..<10).map { "\"c\($0)\":\"1,2\($0)4.50 EUR\"" }.joined(separator: ",")
    let columns = (0..<10).map { "{\"key\":\"c\($0)\",\"title\":\"C\"}" }.joined(separator: ",")
    let rows = repeatElement("{\"cells\":{\(cells)}}", count: 200).joined(separator: ",")
    let sums = (0..<20).map {
      "{\"type\":\"stat\",\"id\":\"s\($0)\",\"value\":{\"rule\":\"sum\",\"of\":{\"block\":\"t\",\"field\":\"c\($0 % 10)\"}}}"
    }.joined(separator: ",")
    let text =
      "{\"v\":1,\"id\":\"vw_01JZ0000000000000000000001\",\"rev\":1,\"title\":\"T\",\"blocks\":[{\"type\":\"table\",\"id\":\"t\",\"columns\":[\(columns)],\"rows\":[\(rows)]},\(sums)]}"
    let view = try JSONDecoder().decode(KitView.self, from: Data(text.utf8))
    // It took two seconds of an optimised build when each cell was matched against patterns. The best of
    // three: the first also loads the code. A simulator on a shared machine needs several times what a Mac needs,
    // so the limit that counts is the Mac's.
    let rounds = (0..<3).map { _ in ContinuousClock().measure { _ = Rules.derive(view) } }
    let took = try #require(rounds.min())
    #if targetEnvironment(simulator)
      let limit = Duration.seconds(10)
    #else
      let limit = Duration.seconds(3)
    #endif
    #expect(took < limit, "\(took)")
  }

  @Test("sorting, shuffling, words, tints and spans are those of the host")
  func orders() throws {
    for c in vectors.sorts { #expect(Rules.sorted(c.rows, by: c.by) == c.is, "\(c.by)") }
    for c in vectors.shuffles { #expect(Rules.shuffled(c.ids, seed: c.seed) == c.is) }
    guard case .slider(let slider) = try drawn("08").block("w_price") else {
      return #expect(Bool(false))
    }
    for c in vectors.words { #expect(Rules.word(slider, c.value) == c.is) }
    for c in vectors.tints { #expect(Rules.tint(c.value, max: c.max) == c.is) }
    for c in vectors.firsts { #expect(Rules.first(c.x, span: c.span) == c.is, "\(c.span)") }
    #expect(Rules.thinned(vectors.thinned.values, max: vectors.thinned.max) == vectors.thinned.is)
  }

  @Test("a tap changes the state as on the host")
  func taps() throws {
    for c in vectors.taps {
      #expect(
        Rules.tapped(try drawn(c.view), state: c.state, op: c.op, seed: c.seed) == c.is, "\(c.name)"
      )
    }
    for c in vectors.held { #expect(Rules.held(try drawn(c.view), c.block, c.value) == c.is) }
    guard case .choice(let chips) = try drawn("03").block("before") else {
      return #expect(Bool(false))
    }
    for c in vectors.chosen {
      #expect(Rules.chosen(chips, state: c.state, option: c.option) == c.is)
    }
  }

  @Test("a quiz goes on as on the host")
  func quiz() throws {
    let view = try drawn("09b")
    guard case .choice(let quiz) = view.blocks.first else { return #expect(Bool(false)) }
    var state: KitState = [:]
    for step in vectors.quiz {
      state = Rules.answered(quiz, state: state, option: step.option)
      #expect(Rules.quiz(quiz, state: state) == step.shown)
      state = Rules.tapped(view, state: state, op: LocalOp(op: .next, block: quiz.id))
      #expect(Rules.quiz(quiz, state: state) == step.after)
      #expect(state == step.state)
    }
  }

  @Test("a card has the same blocks, rows and lines as the host says")
  func cards() throws {
    for c in vectors.cards {
      let view = Rules.derive(try drawn(c.view), state: c.state).view
      #expect(Rules.cardBlocks(view, state: c.state) == c.blocks, "\(c.view)")
      for cut in c.cuts {
        let block = try #require(view.block(cut.block))
        #expect(
          Rules.cut(view, block, state: c.state, now: c.now) == cut.groups, "\(c.view) \(cut.block)"
        )
      }
    }
  }

  @Test("a total row stands below what is sorted, and is none of the rows that a card hides")
  func totals() throws {
    for totals in vectors.totals {
      let bill = try #require(totals.view.blocks.first)
      for c in totals.cases {
        let standing = Rules.standing(totals.view, bill, state: c.state)
        #expect(standing.map(\.index) == c.rows, "\(c.state)")
        #expect(Rules.cut(totals.view, bill, state: c.state) == c.groups, "\(c.state)")
        #expect(
          Rules.sayUnshown(totals.view, bill, state: c.state) ?? "" == c.unshown, "\(c.state)")
      }
    }
  }
}

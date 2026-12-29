import CoreGraphics
import Foundation
import Look
import SwiftUI
import Testing
import XinuProtocol

@testable import XinuKit

/// What the kit does by itself, whatever a bot or a host sends: no view ends the app, hides an act or a warning, or
/// makes itself more important than it is.
@MainActor @Suite struct TrustTests {
  /// A view as it comes from the host.
  static func view(_ blocks: String, _ more: String = "") throws -> KitView {
    let text = """
      {"v":1,"id":"vw_01JZ0000000000000000000097","rev":1,"title":"Sent","blocks":[\(blocks)]\(more)}
      """
    return try JSONDecoder().decode(KitView.self, from: Data(text.utf8))
  }

  private func view(_ blocks: String, _ more: String = "") throws -> KitView {
    try Self.view(blocks, more)
  }

  private func page(_ model: KitModel, width: CGFloat = 353, size: DynamicTypeSize = .large)
    -> CGSize
  {
    XinuKitTests.size(
      of: KitPage(model, bot: .app) { _ in }.drawnStill(at: Self.now), width: width, size: size)
  }

  private func card(_ model: KitModel) -> CGSize {
    XinuKitTests.size(
      of: KitCard(model, bot: .app) { _ in }.drawnStill(at: Self.now), width: 334)
  }

  private static let now = Drawn.clock.stamp("2027-03-11T09:41").date ?? .now
  private var clock: Clock {
    Clock(
      now: Self.now, locale: Locale(identifier: "en_GB"),
      calendar: Calendar(identifier: .gregorian), timeZone: .gmt)
  }

  // MARK: Numbers

  nonisolated static let numbers = [
    #"{"type":"calendar","id":"m","kind":"month","from":"2027-03-01","to":"2027-03-31","max":1,"values":[{"day":"2027-03-02","value":1e19}]}"#,
    #"{"type":"stat","id":"s","label":"Long","value":1e19,"unit":"min"}"#,
    #"{"type":"chart","id":"c","kind":"line","x":["a","b"],"series":[{"name":"One","values":[1e17,100000000000000016]}]}"#,
    #"{"type":"chart","id":"c","kind":"line","x":["a","b"],"series":[{"name":"One","values":[-1.7e308,1.7e308]}]}"#,
    #"{"type":"chart","id":"c","kind":"bars","unit":"h","x":["a","b"],"series":[{"name":"One","values":[1e-300,1.7e308]}],"goal":1e200}"#,
    #"{"type":"slider","id":"l","label":"Much","min":-1.7e308,"max":1.7e308,"value":1e300,"words":["a","b"]}"#,
    #"{"type":"stepper","id":"p","label":"Many","value":9223372036854775807}"#,
    #"{"type":"table","id":"t","columns":[{"key":"a","title":"A"},{"key":"n","title":"N","kind":"duration","unit":"min"},{"key":"s","title":"S","kind":"share","of":["n"]}],"rows":[{"cells":{"a":"x","n":1e300}},{"cells":{"a":"y","n":1e-300}}],"total":["n"]}"#,
    #"{"type":"list","id":"r","rows":[{"title":"Row","end":1e300,"spark":[-1.7e308,1.7e308]},{"title":"Two","end":-1e19}],"unit":"min"}"#,
  ]

  @Test(arguments: numbers) func noNumberEndsTheApp(block: String) throws {
    let model = KitModel(try view(block))
    for size in [DynamicTypeSize.large, .accessibility5] {
      let found = page(model, size: size)
      #expect(found.width <= 353.5 && found.height > 0)
    }
    #expect(card(model).width <= 334.5)
    // One more than the largest number is not a crash either.
    model.set("p", to: .integer(.max))
  }

  @Test func aChartThatGetsShorterWhileAPointIsRead() throws {
    let days = (1...30).map { "\"2027-02-\($0 < 10 ? "0" : "")\(min($0, 28))\"" }
    let long = """
      {"type":"chart","id":"c","kind":"line","x":[\(days.joined(separator: ","))],
       "series":[{"name":"One","values":[\((1...30).map(String.init).joined(separator: ","))]}]}
      """
    let model = KitModel(try view(long))
    model.reading["c"] = 29
    _ = page(model)
    model.take(
      try view(
        #"{"type":"chart","id":"c","kind":"line","x":["2027-02-01","2027-02-02"],"series":[{"name":"One","values":[1,2]}]}"#
      ))
    #expect(page(model).height > 40)
  }

  // MARK: Nothing is lost

  private static let menu = """
    {"type":"choice","id":"kind","kind":"chips","options":[{"title":"Fish"},{"title":"Meat"}]},
    {"type":"list","id":"dishes","where":{"field":"kind","control":"kind"},
     "rows":[{"title":"Roast","cells":{"kind":"Meat"}}]}
    """

  @Test func aFilterThatFindsNothingKeepsItsControls() throws {
    let model = KitModel(
      try view(Self.menu, #","actions":[{"id":"a","label":"Ask","does":{"ask":"More"}}]"#))
    guard case .choice(let chips)? = model.view.block("kind") else { return #expect(Bool(false)) }
    model.pick("Fish", in: chips)
    #expect(Compose(model).start == nil)
    #expect(page(model).height > 100)
  }

  @Test(arguments: [KitFreshness.fresh, .waiting("Reading")])
  func whatIsAlwaysSaidIsAlwaysSaid(freshness: KitFreshness) throws {
    func height(_ fixed: String) throws -> CGFloat {
      let model = KitModel(try view(#"{"type":"list","id":"l","title":"Dishes","rows":[]}"#, fixed))
      model.freshness = freshness
      return card(model).height
    }
    let note = #","fixed":[{"kind":"untrusted","text":"Made from text that came from outside."}]"#
    #expect(try height(note) > height("") + 20)
  }

  @Test func whyARowWasNotCheckedIsReadToItsEnd() throws {
    func height(_ state: String, _ reason: String) throws -> CGFloat {
      let row = "{\"title\":\"Rail\",\"state\":\"\(state)\",\"detail\":\"\(reason)\"}"
      return card(KitModel(try view(#"{"type":"list","id":"l","rows":["# + row + "]}"))).height
    }
    let long = "It asks for a sign-in that nobody has given to me, so I left it out for now."
    #expect(try height("not_checked", long) > height("not_checked", "Closed") + 10)
    #expect(try height("done", long) == height("done", "Closed"))
  }

  @Test(arguments: ["both", "between"], [DynamicTypeSize.large, .accessibility5])
  func aSecondOpinionShowsTheWholeDetail(id: String, letters: DynamicTypeSize) {
    let long = String(repeating: "Check the last day. ", count: 17) + "It falls on Tuesday."
    let short = "Tuesday."
    let names = id == "both" ? ["One", "Two"] : ["They agree", "They differ"]
    func height(
      _ detail: String, _ form: KitForm, _ width: CGFloat, title: String = "Second opinion"
    )
      -> CGFloat
    {
      let list = Block.list(
        ListBlock(id: id, rows: names.map { ListRow(title: $0, detail: detail) }))
      let lead = Block.list(
        ListBlock(id: "both", rows: [ListRow(title: "One"), ListRow(title: "Two")]))
      let view = KitView(
        id: "v", rev: 1, title: title, lead: "both", blocks: id == "both" ? [list] : [lead, list])
      let drawn = BlockView(block: list).environment(KitModel(view)).environment(\.kitForm, form)
        .drawnStill(at: Self.now)
      return size(of: drawn, width: width, size: letters).height
    }

    for form in [KitForm.page, .panel] {
      let width: CGFloat = form == .page ? 280 : 484
      let row = VStack(alignment: .leading, spacing: 0) {
        Text(verbatim: names[0]).letters(.rowTitle).cut()
        Text(verbatim: long).letters(.small).wraps()
      }
      let whole = size(of: row, width: width, size: letters)
      #expect(height(long, form, width) >= 2 * whole.height)
      if !letters.isAccessibilitySize {
        #expect(
          height(long, form, width, title: "Trips") == height(short, form, width, title: "Trips"))
      }
    }
    if !letters.isAccessibilitySize {
      #expect(height(long, .card, 334) == height(short, .card, 334))
    }
  }

  @Test func whatTheViewNoLongerHasIsNotSent() throws {
    let before = """
      {"type":"slider","id":"old","label":"Old","min":0,"max":10,"value":1},
      {"type":"slider","id":"most","label":"Most","min":0,"max":10,"value":1},
      {"type":"choice","id":"ch","kind":"chips","many":true,"options":[{"title":"x"},{"title":"y"}]},
      {"type":"field","id":"f","label":"Words"}
      """
    let after = """
      {"type":"slider","id":"most","label":"Most","min":0,"max":5,"value":1},
      {"type":"choice","id":"ch","kind":"chips","many":true,"options":[{"title":"x"},{"title":"z"}]},
      {"type":"field","id":"f","label":"Words"}
      """
    let state: KitState = [
      "old": .integer(7), "most": .integer(9), "ch": .array([.string("x"), .string("y")]),
      "f": .string("Typed"), "gone:sort": .string("a"),
    ]
    let wanted: KitState = [
      "most": .integer(5), "ch": .array([.string("x")]), "f": .string("Typed"),
    ]
    let taken = KitModel(try view(before), state: state)
    taken.take(try view(after))
    #expect(taken.standing == wanted)
    // The same where the state comes from the device.
    #expect(KitModel(try view(after), state: state).standing == wanted)
  }

  /// A tap on one control leaves every other where the bot sends it.
  @Test func aTapOnAChipFreezesNothingElse() throws {
    let sent = { (value: Int) in
      """
      {"type":"slider","id":"s","label":"Much","min":0,"max":10,"value":\(value)},
      {"type":"choice","id":"c","kind":"chips","options":[{"title":"x"},{"title":"y"}]}
      """
    }
    let model = KitModel(try view(sent(3)))
    guard case .choice(let chips)? = model.view.block("c") else { return #expect(Bool(false)) }
    model.pick("x", in: chips)
    #expect(model.state == ["c": .array([.string("x")])])
    model.take(try view(sent(8)))
    #expect(model.standing["s"]?.double == 8)
  }

  @Test func theHeadingOfAListCountsWhatStands() throws {
    let rows = ["Fish", "Meat", "Meat"].map { "{\"title\":\"A\",\"cells\":{\"kind\":\"\($0)\"}}" }
    let model = KitModel(
      try view(
        """
        {"type":"choice","id":"kind","kind":"chips","options":[{"title":"Fish"},{"title":"Meat"}]},
        {"type":"list","id":"l","title":"Dishes","where":{"field":"kind","control":"kind"},
         "rows":[\(rows.joined(separator: ","))]}
        """))
    let count = { () -> String? in
      guard case .list(let list)? = model.view.block("l") else { return nil }
      return list.asideWords(nil, model.parts(of: .list(list), in: .page, self.clock), self.clock)
    }
    #expect(count() == "3")
    guard case .choice(let chips)? = model.view.block("kind") else { return #expect(Bool(false)) }
    model.pick("Fish", in: chips)
    #expect(count() == "1")
  }

  // MARK: What is there and what is not

  @Test func aBlockStandsOnlyWhenItsConditionHolds() throws {
    let model = KitModel(
      try view(
        """
        {"type":"choice","id":"how","kind":"segment","value":["train"],
         "options":[{"title":"Train","id":"train"},{"title":"Car","id":"car"}]},
        {"type":"text","id":"t","text":"Platform 4","when":{"field":"how","is":"train"}},
        {"type":"text","id":"c","text":"Garage 2","when":{"field":"how","is":"car"}}
        """))
    #expect(Compose(model).top.map(\.id) == ["how", "t"])
    model.set("how", to: .array([.string("car")]))
    #expect(Compose(model).top.map(\.id) == ["how", "c"])
    model.set("how", to: .array([]))
    #expect(Compose(model).top.map(\.id) == ["how"])
  }

  @Test func aChartSaysInWordsWhatItShows() throws {
    let model = KitModel(
      try view(
        #"{"type":"chart","id":"c","kind":"line","title":"Worth","unit":"EUR","x":["2027-02-09","2027-02-10"],"series":[{"name":"Fund","values":[100,1200]}],"goal":1500}"#
      ))
    guard case .chart(let chart)? = model.view.block("c") else { return #expect(Bool(false)) }
    let spoken = ChartWords(chart, clock).spoken
    for part in ["Worth", "Fund", "100", "9 February", "1,200", "10 February", "1,500"] {
      #expect(spoken.contains(part), "\(part) in \(spoken)")
    }
  }

  /// The age is what lies between two moments, and one of them comes from outside.
  @Test(arguments: [Int.min, .max]) func noMomentEndsTheApp(asOf: Int) throws {
    let model = KitModel(
      try view(#"{"type":"text","id":"t","text":"Words"}"#, #","asOf":\#(asOf)"#))
    model.freshness = .old(.cannotReach)
    #expect(page(model).height > 0)
  }

  /// The age, the way back and what became of a tap stand at the foot, wherever the view stands.
  @Test func theLinesAtTheFootAreThere() throws {
    let model = KitModel(try view(#"{"type":"text","id":"t","text":"Words"}"#, #","asOf":1"#))
    let places: [(KitModel) -> CGFloat] = [
      { self.card($0).height }, { self.page($0).height },
      { model in
        XinuKitTests.size(
          of: KitPanel(model, bot: .app) { _ in }.drawnStill(at: Self.now), width: 484
        ).height
      },
    ]
    for height in places {
      let bare = height(model)
      model.freshness = .old(.cannotReach)
      #expect(height(model) > bare + 15)
      model.freshness = .fresh
      model.changed = "The bot moved two rows"
      #expect(height(model) > bare + 15)
      model.changed = nil
      model.said = "Still at your last tap"
      #expect(height(model) > bare + 15)
      model.said = nil
    }
  }

  // MARK: Acts

  private static let needs = """
    {"type":"list","id":"l","lead":"state","rows":[
     {"title":"Payment of 420 EUR","state":"need","action":"a"},
     {"title":"Payment of 80 EUR","state":"need","action":"b"}]}
    """

  /// A black pill is about 60 by 32.
  @Test func aBotDoesNotDrawBlackPillsInRows() throws {
    let acts =
      #","actions":[{"id":"a","label":"Go on","role":"soft","does":{"ask":"x"}},{"id":"b","label":"Go on","does":{"ask":"y"}}]"#
    let drawn = KitCard(KitModel(try view(Self.needs, acts)), bot: .app) { _ in }
    let bare = KitCard(KitModel(try view(Self.needs)), bot: .app) { _ in }
    #expect(ink(drawn.drawnStill(at: Self.now)) - ink(bare.drawnStill(at: Self.now)) < 1000)
  }

  /// A card is cut at its edge, and a mark stands at that edge.
  @Test(arguments: [DynamicTypeSize.large, .xxxLarge, .accessibility5])
  func theBotAtWorkStaysInItsMark(size: DynamicTypeSize) {
    let marks: [(AnyView, CGFloat)] = [
      (
        AnyView(StateMark(state: .now)),
        size.isAccessibilitySize ? KitSize.tickLargest : KitSize.rowMark
      ),
      (AnyView(EventMark(state: .now)), KitSize.eventMark),
    ]
    for (mark, side) in marks {
      let around = mark.padding(20).dynamicTypeSize(size)
      let cut = mark.frame(width: side, height: side).clipped().padding(20).dynamicTypeSize(size)
      #expect(count(around, width: nil) { $0[3] > 0 } == count(cut, width: nil) { $0[3] > 0 })
    }
  }

  /// How many points of a card are drawn as dark as ink.
  private func ink(_ view: some View) -> Int {
    count(view, width: 334) { $0[3] > 250 && $0[0] < 60 && $0[1] < 60 && $0[2] < 60 }
  }

  /// How many points of a picture are as asked: red, green, blue and how solid.
  private func count(
    _ view: some View, width: CGFloat?, where isMeant: ([UInt8]) -> Bool
  ) -> Int {
    let renderer = ImageRenderer(
      content: view.environment(\.avatarsHoldStill, true).environment(\.colorScheme, .light)
        .frame(width: width))
    guard let image = renderer.cgImage else { return 0 }
    var bytes = [UInt8](repeating: 0, count: image.width * image.height * 4)
    let space = CGColorSpaceCreateDeviceRGB()
    bytes.withUnsafeMutableBytes { raw in
      let context = CGContext(
        data: raw.baseAddress, width: image.width, height: image.height, bitsPerComponent: 8,
        bytesPerRow: image.width * 4, space: space,
        bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)
      context?.draw(
        image, in: CGRect(x: 0, y: 0, width: image.width, height: image.height))
    }
    return stride(from: 0, to: bytes.count, by: 4).count { at in
      isMeant(Array(bytes[at..<at + 4]))
    }
  }

  @Test func everyActCanBeReached() throws {
    let act = #","actions":[{"id":"a","label":"Ask why","does":{"ask":"Why?"}}]"#
    let month =
      #"{"type":"calendar","id":"m","kind":"month","from":"2027-03-01","to":"2027-03-31","events":[{"title":"Dentist","at":"2027-03-11T15:30","action":"a"}]}"#
    #expect(Compose(KitModel(try view(month, act))).foot.map(\.id) == ["a"])
    let stat = { (action: String) in
      #"{"type":"stat","id":"s","label":"Worth","value":12\#(action)}"#
    }
    let with = page(KitModel(try view(stat(#","action":"a""#), act))).height
    #expect(with > page(KitModel(try view(stat("")))).height + 15)
  }

  // MARK: Long words

  nonisolated static let long = String(repeating: "Extraordinary ", count: 14)
  nonisolated static let wide = [
    #"{"type":"list","id":"l","title":"Rows","aside":"\#(long)","rows":[{"title":"Row","end":"\#(long)"},{"title":"Two","end":"3"}]}"#,
    #"{"type":"list","id":"l","rows":[{"title":"Row","end":"\#(long)","endNote":"\#(long)","action":"a"}]}"#,
    #"{"type":"list","id":"l","rows":[{"title":"Row","end":1e300}]}"#,
    #"{"type":"stat","id":"s","label":"Large","value":1e300,"unit":"EUR"}"#,
  ]

  @Test(arguments: wide) func longWordsStayInTheFrame(block: String) throws {
    let acts = #","actions":[{"id":"a","label":"Go on","role":"soft","does":{"ask":"x"}}]"#
    let model = KitModel(try view(block, acts + ",\"aside\":\"\(Self.long)\""))
    #expect(page(model).width <= 353.5)
    #expect(card(model).width <= 334.5)
  }

  /// What stands at the right ends at the edge of its row, also where it breaks into lines.
  @Test(arguments: [DynamicTypeSize.large, .xLarge, .xxxLarge])
  func aRowIsAsWideAsItsPlace(letters: DynamicTypeSize) {
    let row = Beside(gap: KitSpace.row, isOnLine: false) {
      Text(verbatim: "1 refund not known · 1 cost not known").letters(.small).wraps()
        .frame(maxWidth: .infinity, alignment: .leading)
      Text(verbatim: "currency not known").letters(.rowEndNote).wraps()
    }
    for width in [180, 215, 247, 301] as [CGFloat] {
      let found = size(of: row, width: width, size: letters).width
      #expect(abs(found - width) < 1, "\(found) of \(width)")
    }
  }

  // MARK: The largest letters

  /// "Changed" beside a flight was pressed to a line that nobody could read.
  @Test func aMarkKeepsItsHeightWhereRoomIsShort() {
    let mark = Tag("A mark of several words")
    let (whole, short) = (size(of: mark, width: 70), size(of: Pressed { mark }, width: 70))
    #expect(whole.height > KitSize.tag + 5)
    #expect(abs(short.height - whole.height) < 1, "\(short.height) of \(whole.height)")
  }

  @Test func aNumberDoesNotBreakInItself() {
    #expect(Figure.parts("250,000.00 EUR") == ["250,000.00", "EUR"])
    #expect(Figure.parts("130 + 0 fees") == ["130 + 0", "fees"])
    #expect(Figure.parts("EUR 12") == ["EUR 12"] && Figure.parts("12%") == ["12%"])
    func room(_ view: some View, _ width: CGFloat, _ letters: DynamicTypeSize = .accessibility5)
      -> CGSize
    { size(of: view.letters(.rowEnd), width: width, size: letters) }
    let number = Text(verbatim: "250,000.00")
    let (figure, plain) = (Figure(words: "250,000.00 EUR"), Text(verbatim: "250,000.00 EUR"))
    let whole = room(number, 2000)
    #expect(room(figure, 2000).height < whole.height * 1.5)
    #expect(room(figure, whole.width + 4).height > whole.height * 1.5)
    // The Mac has one size of letters, and nothing smaller to go to.
    guard room(number, 2000, .accessibility3).width < whole.width - 8 else { return }
    #expect(room(figure, whole.width - 8).height < room(plain, whole.width - 8).height - 8)
  }

  // MARK: Sums

  private static let costs = """
    {"type":"choice","id":"kind","kind":"chips","options":[{"title":"food"},{"title":"home"}],"value":["food"]},
    {"type":"table","id":"t","where":{"field":"kind","control":"kind"},"total":["cost"],
     "columns":[{"key":"what","title":"What"},{"key":"cost","title":"Cost","kind":"money","unit":"EUR"}],
     "rows":[{"cells":{"what":"Bread","cost":3,"kind":"food"}},
      {"cells":{"what":"Fish","cost":"12.50 EUR","kind":"food"}},
      {"cells":{"what":"Rent","cost":900,"kind":"home"}}]}
    """

  /// 3 and "12.50 EUR" of the food, and nothing of the rent that the filter hides: the same on every place.
  @Test func theFootOfATableIsWhatStandsOverIt() throws {
    let sum =
      #","actions":[]"# + #","aside":{"rule":"sum","of":{"block":"t","field":"cost"}}"#
    let model = KitModel(try view(Self.costs, sum))
    guard case .table(let table)? = model.view.block("t") else { return #expect(Bool(false)) }
    let words = TableWords(
      table, clock, model.parts(of: .table(table), in: .page, clock))
    #expect(words.sum(table.columns[1], withUnit: true) == "15.50 EUR")
    #expect(model.view.aside?.amount(clock) == "15.50 EUR")
    #expect(words.foot(isNarrow: false)?.end == "15.50 EUR")
    #expect(words.foot(isNarrow: true)?.end == "15.50 EUR")
    #expect(words.notKnown == nil)
  }

  @Test func aSumSaysWhichRowsItDoesNotKnow() throws {
    let model = KitModel(
      try view(
        Self.costs.replacing("\"cost\":3,", with: "").replacing(",\"value\":[\"food\"]", with: "")))
    guard case .table(let table)? = model.view.block("t") else { return #expect(Bool(false)) }
    let words = TableWords(
      table, clock, model.parts(of: .table(table), in: .page, clock))
    #expect(words.sum(table.columns[1], withUnit: true) == "912.50 EUR")
    #expect(words.foot(isNarrow: true)?.detail == "1 cost not known")
  }

  /// The foot adds up rows that a finger has hidden, so it goes with them and comes back with them.
  @Test func noFootStandsUnderRowsThatAFingerChose() throws {
    let model = KitModel(
      try view(
        #"{"type":"table","id":"t","total":["cost"],"columns":[{"key":"what","title":"What"},{"key":"cost","title":"Cost","kind":"money","unit":"EUR"}],"rows":[{"cells":{"what":"Bread","cost":30}},{"cells":{"what":"Rent","cost":60}}]}"#
      ))
    let seen = { () throws -> (rows: Int, foot: [String?]) in
      guard case .table(let table)? = model.view.block("t") else { return (0, []) }
      let parts = model.parts(of: .table(table), in: .page, clock)
      let words = TableWords(table, clock, parts)
      return (
        parts.reduce(0) { $0 + $1.rows.count },
        [true, false].map { words.foot(isNarrow: $0)?.end }
      )
    }
    let cheap = LocalOp(op: .filter, block: "t", where: Filter(field: "cost", atMost: .number(40)))
    for (rows, foot) in [(2, "90 EUR"), (1, nil), (2, "90 EUR")] as [(Int, String?)] {
      let now = try seen()
      #expect(now.rows == rows && now.foot == [foot, foot], "\(now)")
      model.apply(cheap)
    }
  }

  /// The host has worked it out for the region that stood first, and has named the currency of that one.
  @Test func aSumIsInTheCurrencyOfTheRowsThatStand() throws {
    let model = KitModel(
      try view(
        """
        {"type":"stat","id":"sum","label":"Together","value":{"rule":"sum","of":{"block":"offers"},"result":10,"unit":"EUR"}},
        {"type":"choice","id":"region","kind":"chips","options":[{"title":"Europe"},{"title":"US"}],"value":["Europe"]},
        {"type":"list","id":"offers","where":{"field":"region","control":"region"},
         "rows":[{"title":"a","end":"10 EUR","cells":{"region":"Europe"}},
          {"title":"b","end":"25 USD","cells":{"region":"US"}}]}
        """))
    for (region, said) in [("Europe", "10 EUR"), ("US", "25 USD"), ("Europe", "10 EUR")] {
      model.apply(LocalOp(op: .set, block: "region", to: .text(region)))
      guard case .stat(let stat)? = model.view.block("sum"),
        case .choice(let choice)? = model.view.block("region")
      else { return #expect(Bool(false)) }
      #expect(stat.value.amount(clock) == said)
      // A button sets the choice, and the choice shows it.
      #expect(model.picked(choice) == [region])
    }
  }

  /// Two gaps of two kinds, each by the name of its column.
  @Test func theFootNamesWhatIsMissing() throws {
    let model = KitModel(
      try view(
        """
        {"type":"table","id":"t","total":["time","cost"],"columns":[{"key":"what","title":"What"},
         {"key":"time","title":"Crossing","kind":"duration"},
         {"key":"cost","title":"Cost","kind":"money","unit":"EUR"}],
         "rows":[{"cells":{"what":"Day boat","time":335}},{"cells":{"what":"Night boat","time":240}},
          {"cells":{"what":"Old boat","cost":120}}]}
        """))
    guard case .table(let table)? = model.view.block("t") else { return #expect(Bool(false)) }
    let words = TableWords(table, clock, model.parts(of: .table(table), in: .page, clock))
    #expect(words.notKnown == "1 crossing not known · cost not known for 2")
    // Where the table has a dash the rows of a phone and a card have one too.
    for (isNarrow, place) in [(false, 1), (true, 2)] {
      let row = words.row(table.rows[place], number: nil, isNarrow: isNarrow)
      #expect(row.end == "\u{2013}" && row.spoken(clock).contains("not known"))
    }
  }

  /// "Cost" beside "Refund, USD" reads as dollars.
  @Test func eachMoneySaysItsOwnWhereTheyDiffer() {
    func heads(_ units: String?...) -> [String] {
      let columns =
        units.enumerated().map { Column(key: "\($0)", title: "C\($0)", kind: .money, unit: $1) }
      let table = TableBlock(
        id: "t", columns: [Column(key: "n", title: "Name")] + columns, rows: [])
      let words = TableWords(table, clock)
      return columns.map(words.head)
    }
    #expect(heads("EUR", "USD") == ["C0, EUR", "C1, USD"])
    #expect(heads("EUR", "USD", "EUR") == ["C0, EUR", "C1, USD", "C2, EUR"])
    // One money is said once, whichever way it is written.
    #expect(heads("EUR", "EUR") == ["C0", "C1, EUR"])
    #expect(heads("€", "EUR") == ["C0", "C1, EUR"])
  }

  /// A price without a currency beside others in euros: nobody guesses, and every place says so.
  @Test func aCurrencyThatNobodyGaveIsNotGuessed() throws {
    func words(_ refund: String, _ cell: String) throws -> (TableWords, TableBlock) {
      let model = KitModel(
        try view(
          """
          {"type":"table","id":"t","total":["refund","cost"],"columns":[{"key":"n","title":"Name"},
           {"key":"refund",\(refund),"kind":"money"},
           {"key":"cost","title":"Cost","kind":"money","unit":"EUR"}],
           "rows":[{"cells":{"n":"Rent","refund":\(cell),"cost":900}},{"cells":{"n":"Water","cost":40}}]}
          """))
      guard case .table(let table)? = model.view.block("t") else {
        throw CocoaError(.fileReadCorruptFile)
      }
      return (
        TableWords(table, clock, model.parts(of: .table(table), in: .page, clock)), table
      )
    }
    let (bare, table) = try words(#""title":"Refund""#, "120")
    let (refund, rent) = (table.columns[1], table.rows[0])
    #expect(
      table.columns.dropFirst().map(bare.head) == ["Refund, currency not known", "Cost, EUR"])
    #expect(bare.fact(rent, refund) == "120 refund, currency not known")
    #expect(bare.both(rent, refund).said == "120, currency not known")
    // What is not there has no currency that could be missing.
    #expect(bare.both(table.rows[1], refund).said == nil)
    // Where the rows end in the other column, and where they end in this one.
    #expect(
      bare.foot(isNarrow: false)?.facts == [
        "1 refund not known", "120 refund, currency not known",
      ])
    let foot = bare.foot(isNarrow: true)
    #expect(foot?.end == "120" && foot?.endNote == "currency not known")
    #expect(bare.row(rent, number: nil, isNarrow: true).endNote == "currency not known")
    // The cell or the title says it, so nothing is missing.
    let (own, said) = try words(#""title":"Refund""#, #""120 USD""#)
    #expect(own.head(said.columns[1]) == "Refund")
    let (named, titled) = try words(#""title":"Refund (USD)""#, "120")
    #expect(named.head(titled.columns[1]) == "Refund (USD)")
  }

  /// A card has room for few words. What a sum lacks is the last of them to go, and it is never cut.
  @Test(arguments: [DynamicTypeSize.large, .xLarge, .xxLarge, .xxxLarge])
  func aCardNeverShowsAPartAsTheWhole(letters: DynamicTypeSize) throws {
    let model = KitModel(
      try view(
        """
        {"type":"table","id":"t","total":["cost","time"],"columns":[{"key":"n","title":"Ferry"},
         {"key":"time","title":"Crossing","kind":"duration","unit":"min"},
         {"key":"cost","title":"Cost","kind":"money","unit":"EUR"}],"sort":"time",
         "rows":[{"cells":{"n":"Morning star","time":95,"cost":1284.3}},
          {"cells":{"n":"Seagull","time":70,"cost":212}},{"cells":{"n":"Night boat","time":410}}]}
        """))
    guard case .table(let table)? = model.view.block("t") else { return #expect(Bool(false)) }
    let words = TableWords(
      table, clock, model.parts(of: .table(table), in: .card, clock), sort: "time")
    let foot = try #require(words.foot(isNarrow: true))
    let gap = "1 cost not known"
    #expect(foot.end == "9 h 35" && foot.facts == [gap, "1,496.30 EUR cost"])
    neverCut(gap, in: foot, letters)
  }

  /// The words are there whole on the line of facts of a card, however narrow it is.
  private func neverCut(_ gap: String, in row: ListRowWords, _ letters: DynamicTypeSize) {
    for width in [70, 130, 190, 250, 330] as [CGFloat] {
      let line = FactLine(facts: row.facts, isCut: true, kept: row.kept)
      let alone = size(of: Text(verbatim: gap).letters(.small).wraps(), width: width, size: letters)
      #expect(size(of: line, width: width, size: letters).height >= alone.height - 0.5)
      #if os(macOS)
        let seen = Seen(line.dynamicTypeSize(letters), width: width).parts.map(\.words)
        #expect(seen.contains { $0.contains(gap) }, "\(width): \(seen)")
      #endif
    }
  }

  /// Nobody knows the fees of the ferry that looks cheapest, and the bridge has none.
  private static let ferries = """
    {"type":"table","id":"t","total":["total"],"sort":"total","columns":[{"key":"n","title":"Ferry"},
     {"key":"price","title":"Price","kind":"money","unit":"EUR"},
     {"key":"fees","title":"Fees","kind":"money","unit":"EUR"},
     {"key":"total","title":"Total","kind":"sum","unit":"EUR","of":["price","fees"]}\(score)],
     "rows":[{"id":"a","cells":{"n":"Morning star","price":95}},
      {"id":"b","cells":{"n":"Seagull","price":212,"fees":14}},
      {"id":"c","cells":{"n":"Bridge","price":130,"fees":0}}]}
    """
  private static let score =
    #",{"key":"fit","title":"Fit","kind":"score","parts":[{"field":"total","good":"low"}]}"#

  @Test(arguments: [KitForm.page, .card]) func aRowSaysWhatItsSumLacks(form: KitForm) throws {
    let model = KitModel(try view(Self.ferries.replacing(Self.score, with: "")))
    guard case .table(let table)? = model.view.block("t") else { return #expect(Bool(false)) }
    let words = TableWords(
      table, clock, model.parts(of: .table(table), in: form, clock), sort: "total")
    // What is not known whole is not the cheapest, and stands below the others.
    let rows = words.rows(isNarrow: form == .card, once: false).rows[0]
    #expect(rows.map(\.id) == ["c", "b", "a"])
    #expect(rows.map(\.end) == ["130 EUR", "226 EUR", "95 EUR"])
    #expect(rows.map(\.kept) == [0, 0, 1])
    #expect(rows[2].facts.first == "Fees not known")
    // None is no part of a price.
    #expect(rows.map(\.endNote) == [nil, "212 + 14 fees", nil])
    #expect(rows[2].spoken(clock).contains("Fees not known"))
    #expect(!rows[0].spoken(clock).contains("not known"))
    let foot = try #require(words.foot(isNarrow: form == .card))
    #expect(foot.end == "451 EUR" && foot.facts.first == "1 total not known")
    // The table of the Mac says it under the name and with the number.
    #expect(words.lack(table.rows[0]) == "fees not known")
    #expect(words.both(table.rows[0], table.columns[3]).said == "95 EUR, fees not known")
    #expect(words.both(table.rows[1], table.columns[3]).said == "226 EUR")
    #expect(KitCopy.words(of: model, block: "t").contains("95 EUR (fees not known)"))
  }

  private nonisolated static let unknown = #""price":95}"#
  private nonisolated static let included = #""price":95,"fees":"included"}"#

  /// "Included" is known, and is said as it stands. Only code cannot count with it, and nobody guesses that it is 0.
  @Test(arguments: [KitForm.page, .card]) func aWordInACellIsReadAsItStands(form: KitForm) throws {
    let sent = Self.ferries.replacing(Self.score, with: "")
      .replacing(Self.unknown, with: Self.included)
    let model = KitModel(try view(sent))
    guard case .table(let table)? = model.view.block("t") else { return #expect(Bool(false)) }
    let words = TableWords(
      table, clock, model.parts(of: .table(table), in: form, clock), sort: "total")
    let rows = words.rows(isNarrow: form == .card, once: false).rows[0]
    #expect(rows.map(\.id) == ["c", "b", "a"])
    #expect(rows[2].end == "95 EUR" && rows[2].kept == 1)
    #expect(rows[2].facts == ["Fees included, not ranked"])
    #expect(rows[2].spoken(clock).contains("Fees included, not ranked"))
    #expect(!rows.contains { $0.spoken(clock).contains("not known") })
    let foot = try #require(words.foot(isNarrow: form == .card))
    #expect(foot.end == "451 EUR" && foot.facts.first == "1 fees not counted")
    #expect(
      words.both(table.rows[0], table.columns[3]).said == "95 EUR, fees included, not ranked")
    #expect(
      KitCopy.words(of: model, block: "t").contains("95 EUR (fees included, not ranked)"))
    // Where nothing ranks the rows by the sum, nothing is said of it.
    let free = KitModel(try view(sent.replacing(#""sort":"total","#, with: "")))
    guard case .table(let plain)? = free.view.block("t") else { return #expect(Bool(false)) }
    let said = TableWords(plain, clock, free.parts(of: .table(plain), in: form, clock))
    #expect(said.lack(plain.rows[0]) == "fees included")
  }

  /// Nobody knows whether the row fits, so the table neither shows it nor is silent about it.
  @Test(arguments: [KitForm.page, .card]) func aFilterSaysWhatItCannotJudge(form: KitForm) throws {
    let up = { (most: Int) in
      Self.ferries.replacing(Self.score, with: "").replacing(
        #""sort":"total","#, with: #""sort":"total","where":{"field":"total","atMost":\#(most)},"#)
    }
    for (most, count) in [(150, 1), (100, 0)] {
      let model = KitModel(try view(up(most)))
      guard case .table(let table)? = model.view.block("t") else { return #expect(Bool(false)) }
      let parts = model.parts(of: .table(table), in: form, clock)
      #expect(parts.reduce(0) { $0 + $1.rows.count } == count)
      #expect(model.unshown(.table(table)) == "1 not shown: total not known")
      #if os(macOS)
        let seen: [String] =
          form == .card
          ? Seen(KitCard(model, bot: .app) { _ in }.drawnStill(at: Self.now), width: 334)
            .parts.map(\.words)
          : Seen(KitPage(model, bot: .app) { _ in }.drawnStill(at: Self.now), width: 640)
            .parts.map(\.words)
        #expect(seen.contains { $0.contains("1 not shown: total not known") }, "\(seen)")
        #expect(!seen.contains { $0.contains(KitWords.nothingFits) }, "\(seen)")
      #endif
    }
  }

  /// A column of facts whose word is said with the sum is not said again beside the name.
  @Test func aWordIsSaidOnce() throws {
    let sent = Self.ferries.replacing(Self.unknown, with: Self.included)
      .replacing(#""title":"Fees","kind":"money","unit":"EUR""#, with: #""title":"Fees""#)
    guard case .table(let table)? = KitModel(try view(sent)).view.block("t")
    else { return #expect(Bool(false)) }
    let words = TableWords(table, clock)
    #expect(words.facts(of: table.rows[0]).isEmpty)
    #expect(words.facts(of: table.rows[1]).map(\.key) == ["fees"])
  }

  @Test func whatIsCopiedSaysThatNobodyKnowsTheCurrency() throws {
    let model = KitModel(
      try view(
        """
        {"type":"table","id":"t","columns":[{"key":"n","title":"What"},
         {"key":"refund","title":"Refund","kind":"money"},
         {"key":"cost","title":"Cost","kind":"money","unit":"EUR"}],
         "rows":[{"cells":{"n":"Rent","refund":120,"cost":900}}]}
        """))
    #expect(
      KitCopy.words(of: model, block: "t")
        == "What\tRefund, currency not known\tCost\nRent\t120\t900 EUR")
  }

  @Test func noRowIsBestByWhatNobodyKnows() throws {
    let model = KitModel(try view(Self.ferries))
    guard case .table(let table)? = model.view.block("t") else { return #expect(Bool(false)) }
    let words = TableWords(table, clock, model.parts(of: .table(table), in: .page, clock))
    #expect(table.rows.map { words.isPick($0) } == [false, false, true])
  }

  /// On the narrowest card and with larger letters a part of a total is not drawn without what it lacks.
  @Test(
    arguments: [DynamicTypeSize.large, .xLarge, .xxLarge, .xxxLarge],
    [(row: unknown, gap: "ees not known"), (row: included, gap: "ees included, not ranked")])
  func aPartInARowIsNeverDrawnAlone(letters: DynamicTypeSize, sent: (row: String, gap: String))
    throws
  {
    let ferries = Self.ferries.replacing(Self.score, with: "")
      .replacing(Self.unknown, with: sent.row)
    let model = KitModel(try view(ferries))
    guard case .table(let table)? = model.view.block("t") else { return #expect(Bool(false)) }
    let words = TableWords(table, clock, model.parts(of: .table(table), in: .card, clock))
    let row = words.row(table.rows[0], number: nil, isNarrow: true)
    neverCut("F" + sent.gap, in: row, letters)
    #if os(macOS)
      // The table of the Mac, where a row is no line of facts.
      let page = KitPage(model, bot: .app) { _ in }.drawnStill(at: Self.now)
      let seen = Seen(page.dynamicTypeSize(letters), width: 640).parts.map(\.words)
      #expect(seen.contains { $0.contains("95 EUR, f" + sent.gap) }, "\(seen)")
      #expect(seen.contains { $0.contains("F" + sent.gap) }, "\(seen)")
    #endif
  }

  // MARK: Time

  private func time(_ work: () -> Void) -> Double {
    let began = clock_gettime_nsec_np(CLOCK_THREAD_CPUTIME_ID)
    work()
    return Double(clock_gettime_nsec_np(CLOCK_THREAD_CPUTIME_ID) - began) / 1_000_000
  }

  /// 200 rows of ten amounts, four sliders, twenty sums and a field.
  static func heavy(rows count: Int = 200) throws -> KitView {
    let columns = (0..<10).map { #"{"key":"c\#($0)","title":"C\#($0)","kind":"money"}"# }
    let rows = (0..<count).map { row in
      let cells = (0..<10).map { #""c\#($0)":"\#(row + $0).50 EUR""# }
      return "{\"cells\":{\(cells.joined(separator: ","))}}"
    }
    let sums = (0..<20).map {
      #"{"type":"stat","id":"s\#($0)","label":"Sum","value":{"rule":"sum","of":{"block":"t","field":"c\#($0 % 10)"},"where":{"field":"c1","atLeast":\#($0)}}}"#
    }
    let sliders = (0..<4).map {
      #"{"type":"slider","id":"l\#($0)","label":"L","min":0,"max":100,"value":5}"#
    }
    let table =
      "{\"type\":\"table\",\"id\":\"t\",\"columns\":[\(columns.joined(separator: ","))],\"rows\":[\(rows.joined(separator: ","))]}"
    return try view(
      ([table, #"{"type":"field","id":"f","label":"Words"}"#] + sums + sliders)
        .joined(separator: ","))
  }

  /// A letter in a field that no rule names changes no other value, so nothing is worked out for it.
  @Test func aLetterCostsNothing() throws {
    var model: KitModel?
    let view = try Self.heavy()
    let whole = time { model = KitModel(view) }
    let letter =
      (0..<3).map { count in
        time { model?.set("f", to: .string(String(repeating: "a", count: count + 1))) }
      }.min() ?? 0
    #expect(letter < whole / 20, "\(letter) ms for a letter, \(whole) ms for the view")
  }
}

/// Offers what is in it hardly any height, as a stack does that has given its room away.
private struct Pressed: Layout {
  func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
    subviews.first?.sizeThatFits(ProposedViewSize(width: proposal.width, height: 1)) ?? .zero
  }

  func placeSubviews(
    in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()
  ) {
    subviews.first?.place(at: bounds.origin, proposal: ProposedViewSize(bounds.size))
  }
}

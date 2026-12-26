import Foundation
import Testing
import XinuProtocol

@testable import XinuKit

/// A row that is a total of others is drawn like the foot and is none of the rows that are counted (R-405, point 7).
@MainActor @Suite struct TotalTests {
  private let clock = Drawn.clock

  private func table(_ more: String = "") throws -> KitModel {
    let rows = [("Tiles", 30), ("Paint", 90), ("Oven", 60), ("Sink", 40)].map {
      #"{"id":"\#($0)","cells":{"name":"\#($0)","kind":"\#($0)","cost":\#($1)}}"#
    }
    return KitModel(
      try TrustTests.view(
        """
        {"type":"choice","id":"kind","kind":"chips","options":[{"title":"Tiles"},{"title":"Oven"}]},
        {"type":"table","id":"t","title":"Bill","columns":[{"key":"name","title":"What"},
         {"key":"cost","title":"Cost","kind":"money","unit":"EUR"}\(more)],
         "rows":[\(rows.joined(separator: ",")),
         {"id":"all","isTotal":true,"cells":{"name":"Total","cost":220}}],"sort":"-cost"}
        """))
  }

  private func words(_ model: KitModel, in form: KitForm) throws -> (TableWords, TableBlock) {
    guard case .table(let table)? = model.view.block("t") else {
      throw CocoaError(.fileReadCorruptFile)
    }
    return (
      TableWords(table, clock, model.parts(of: .table(table), in: form, clock), sort: "-cost"),
      table
    )
  }

  @Test func aTotalStandsUnderTheRowsAndIsNotCounted() throws {
    let model = try table()
    let page = try words(model, in: .page).0.groups[0]
    #expect(page.rows.map(\.row.id) == ["Paint", "Oven", "Sink", "Tiles", "all"])
    #expect(page.count == 4)
    // The card holds three rows, the total, and a line for the fourth.
    let card = try words(model, in: .card).0.groups[0]
    #expect(card.rows.last?.row.id == "all" && card.count == 4)
  }

  /// Net, tax and total: a card keeps the last, a page has room for all. What a card hides is told above the total.
  @Test func aPageDrawsEveryTotal() throws {
    let rows = [("Tiles", 30), ("Paint", 90), ("Oven", 60), ("Sink", 40), ("Lamp", 10)].map {
      #"{"title":"\#($0)","end":\#($1)}"#
    }
    let model = KitModel(
      try TrustTests.view(
        """
        {"type":"list","id":"l","rows":[\(rows.joined(separator: ",")),
         {"title":"Net","end":230,"isTotal":true},{"title":"VAT","end":46,"isTotal":true},
         {"title":"Total","end":276,"isTotal":true}]}
        """))
    guard case .list(let list)? = model.view.block("l") else { return #expect(Bool(false)) }
    let page = model.parts(of: .list(list), in: .page, clock)[0]
    #expect(page.rows.map(\.index) == Array(0..<8) && page.count == 5 && page.more == nil)
    let card = model.parts(of: .list(list), in: .card, clock)[0]
    #expect(
      card.rows.map(\.index) == [0, 1, 2, 7] && card.more == "2 more: Sink, Lamp; also Net, VAT")
    #expect(card.rowsBelowMore == 1)
  }

  /// "Kitchen · 2" does not say two of what.
  @Test func aBareNumberSaysWhatItIs() {
    let block = TableBlock(
      id: "t",
      columns: [
        Column(key: "name", title: "What"), Column(key: "hours", title: "Hours", kind: .number),
        Column(key: "cost", title: "Cost", kind: .money, unit: "EUR"),
      ],
      rows: [TableRow(cells: ["name": .string("Oven"), "hours": .number(2), "cost": .number(60)])])
    let words = TableWords(block, clock)
    #expect(words.row(block.rows[0], number: nil, isNarrow: true).detail == "2 hours")
  }

  @Test func aTotalHasNoRankAndIsNoPick() throws {
    let model = try table(
      #",{"key":"fit","title":"Fit","kind":"score","parts":[{"field":"cost","good":"low"}]}"#)
    let (words, block) = try words(model, in: .page)
    let rows = words.rows(isNarrow: false, once: true).rows[0]
    #expect(rows.last?.isTotal == true && rows.dropLast().allSatisfy { !$0.isTotal })
    if case .none? = rows.last?.lead {} else { Issue.record("a total has a rank") }
    #expect(rows.last?.tag == nil)
    // Though the bot marked it.
    var total = try #require(block.rows.last)
    total.pick = true
    #expect(!words.isPick(total))
  }

  @Test func aTotalGoesWhenAFingerTakesRowsOut() throws {
    let model = KitModel(
      try TrustTests.view(
        """
        {"type":"list","id":"l","title":"Bill","lead":"tick","rows":[
         {"title":"Tiles","end":30,"cells":{"kind":"a"}},{"title":"Oven","end":60,"cells":{"kind":"b"}},
         {"title":"Total","end":90,"isTotal":true,"cells":{"kind":"a"}}]}
        """))
    guard case .list(let list)? = model.view.block("l") else { return #expect(Bool(false)) }
    let parts = { model.parts(of: .list(list), in: .page, self.clock) }
    #expect(list.asideWords(nil, parts(), clock) == "2")
    let last = ListRowWords(list.rows[2], in: list, number: 3, clock)
    if case .none = last.lead {} else { Issue.record("a total can be ticked off") }
    model.apply(
      LocalOp(op: .filter, block: "l", where: Filter(field: "kind", is: .text("a"))))
    #expect(parts().flatMap(\.rows).map(\.index) == [0])
  }

  /// The numbers of a draw are given to those who are in it.
  @Test func aTotalIsNotDrawn() throws {
    let model = KitModel(
      try TrustTests.view(
        """
        {"type":"list","id":"l","lead":"number","rows":[{"title":"All","end":2,"isTotal":true},
         {"title":"Kim","end":1},{"title":"Lee","end":1}],"sort":"title"}
        """))
    guard case .list(let list)? = model.view.block("l") else { return #expect(Bool(false)) }
    let rows = model.parts(of: .list(list), in: .page, clock)[0].rows
    #expect(rows.map(\.index) == [1, 2, 0] && rows.prefix(2).map(\.number) == [1, 2])
  }

  /// "games" stands over the rows, whatever the total says under its own number.
  @Test func aTotalDoesNotDecideWhatIsSaidOnce() {
    func row(_ title: String, _ note: String, isTotal: Bool = false) -> ListRowWords {
      var row = ListRowWords(title: title)
      (row.end, row.endNote, row.isTotal) = ("6", note, isTotal)
      return row
    }
    let rows = [row("Kim", "games"), row("Lee", "games")]
    let same = ListRowWords.saidOnce([rows + [row("Total", "games", isTotal: true)]])
    #expect(same.word == "games" && same.rows[0].allSatisfy { $0.endNote == nil })
    let other = ListRowWords.saidOnce([rows + [row("Total", "in March", isTotal: true)]])
    #expect(other.word == "games" && other.rows[0].map(\.endNote) == [nil, nil, "in March"])
  }

  /// Also in the words of a part that is not drawn: the host sends such a list with `pick` and `means`.
  @Test func aRowThatStandsOutSaysWhy() throws {
    let list = ListBlock(
      id: "l", rows: [ListRow(title: "Kim", detail: "Seat 1", pick: true), ListRow(title: "Lee")],
      means: "Has the birthday")
    let said = list.rows.map { ListRowWords($0, in: list, number: 1, clock).detail }
    #expect(said == ["Seat 1 · Has the birthday", nil])
  }
}

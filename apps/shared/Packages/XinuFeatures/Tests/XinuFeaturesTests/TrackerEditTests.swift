import Foundation
import Testing
import XinuCards
import XinuCardsTesting
import XinuKit
import XinuProtocol
import XinuStore
import XinuSync

@testable import XinuFeatures

/// The table of any tracker (L25 rules 29 to 31): what the owner sees of its rows, and what a change does.
@MainActor @Suite struct TrackerEditTests {
  private let alder = TrackerRows.id(1)
  private let lantern = TrackerRows.id(2)
  private let mill = TrackerRows.id(3)
  private let emile = TrackerRows.id(4)

  private func opened(_ host: TrackerFixture) async throws -> (TrackerModel, TrackerCopy) {
    let model = TrackerModel(space: "work", slug: host.page.slug, host: host)
    await model.load()
    return (model, try #require(model.copy))
  }

  private func field(_ name: String) -> TrackerField {
    TrackerRows.dealFields.first { $0.name == name }!
  }

  // MARK: Changes

  @Test func aStaleEditChangesNothingAndShowsBothValues() async throws {
    let host = TrackerRows.dealsHost()
    let (model, copy) = try await opened(host)
    let row = try #require(copy.row(alder))
    let stage = field("stage")
    host.before = {
      host.change(alder, ["stage": .string("passed"), "next_step_due": .null])
    }
    #expect(await model.save(.string("contacted"), in: stage, of: row) == .conflict)

    let conflict = try #require(model.conflicts(of: alder).first)
    #expect(conflict.yours == .string("contacted"))
    #expect(conflict.now == .string("passed"))
    #expect(conflict.also.map(\.field.name) == ["next_step_due"])
    #expect(conflict.also.first?.was == .string("2027-03-12"))
    #expect(conflict.also.first?.now == nil)
    // Nothing was written, there or here.
    #expect(host.page.rows[0].data["stage"] == .string("passed"))
    #expect(host.page.rows[0].rev == 2)
    #expect(model.copy?.row(alder)?.data["stage"] == .string("passed"))
    #expect(host.sent.count == 1)
  }

  @Test func theOwnersValueIsTakenOnlyAfterTheyHaveSeenTheOther() async throws {
    let host = TrackerRows.dealsHost()
    let (model, copy) = try await opened(host)
    let row = try #require(copy.row(alder))
    let stage = field("stage")
    host.before = { host.change(alder, ["stage": .string("passed")]) }
    #expect(await model.save(.string("contacted"), in: stage, of: row) == .conflict)
    // A still newer change is asked about again, even though this device has read it by now.
    host.before = { host.change(alder, ["stage": .string("lead")]) }
    let first = try #require(model.conflicts(of: alder).first)
    #expect(await model.takeMine(first) == .conflict)
    let second = try #require(model.conflicts(of: alder).first)
    #expect(second.now == .string("lead"))
    #expect(host.page.rows[0].data["stage"] == .string("lead"))
    #expect(await model.takeMine(second) == .saved)
    #expect(model.conflicts(of: alder).isEmpty)
    #expect(host.page.rows[0].data["stage"] == .string("contacted"))
    #expect(model.copy?.row(alder)?.rev == 4)
  }

  @Test func theOwnersValueOutlastsALostConnection() async throws {
    let host = TrackerRows.dealsHost()
    let (model, copy) = try await opened(host)
    let row = try #require(copy.row(alder))
    host.before = { host.change(alder, ["stage": .string("passed")]) }
    #expect(await model.save(.string("contacted"), in: field("stage"), of: row) == .conflict)
    let asked = try #require(model.conflicts(of: alder).first)
    host.isCutOff = true
    #expect(await model.takeMine(asked) == .failed)
    #expect(model.refusal(asked.id) != nil)
    #expect(model.conflicts(of: alder) == [asked])
    host.isCutOff = false
    #expect(await model.takeMine(asked) == .saved)
    #expect(host.page.rows[0].data["stage"] == .string("contacted"))
  }

  @Test func theOtherValueCanStay() async throws {
    let host = TrackerRows.dealsHost()
    let (model, copy) = try await opened(host)
    let row = try #require(copy.row(alder))
    host.before = { host.change(alder, ["stage": .string("passed")]) }
    await model.save(.string("lead"), in: field("stage"), of: row)
    model.keepTheirs(try #require(model.conflicts(of: alder).first))
    #expect(model.conflicts(of: alder).isEmpty)
    #expect(host.sent.count == 1)
    #expect(model.copy?.row(alder)?.data["stage"] == .string("passed"))
  }

  @Test func aChangeCarriesTheRevisionAndOnlyItsField() async throws {
    let host = TrackerRows.dealsHost()
    let (model, copy) = try await opened(host)
    let row = try #require(copy.row(lantern))
    #expect(
      await model.save(.string("2027-04-01"), in: field("next_step_due"), of: row) == .saved)
    let sent = try #require(host.sent.first)
    #expect(sent.route == "POST /trackers/work/pipeline/records")
    #expect(
      sent.body == [
        "op": .object([
          "type": .string("upsert"), "recordId": .string(lantern), "rev": .integer(1),
          "values": .object(["next_step_due": .string("2027-04-01")]),
        ])
      ])
    #expect(model.copy?.row(lantern)?.rev == 2)
  }

  @Test func theSameWishOfTwoIsNoConflict() async throws {
    let host = TrackerRows.dealsHost()
    let (model, copy) = try await opened(host)
    let row = try #require(copy.row(alder))
    host.before = { host.change(alder, ["stage": .string("passed")]) }
    #expect(await model.save(.string("passed"), in: field("stage"), of: row) == .saved)
    #expect(model.conflicts(of: alder).isEmpty)
  }

  @Test func aFigureOfTheCompanyIsNotChangedInItsTable() async throws {
    let page = TrackerRows.page(
      "company-metrics", [TrackerField(name: "value", type: .number)], key: ["value"],
      [TrackerRows.row(1, ["value": .integer(4), "status": .string("approved")])])
    let host = TrackerFixture(page)
    let (model, copy) = try await opened(host)
    #expect(model.isFigures)
    let row = try #require(copy.rows.first)
    #expect(await model.save(.integer(5), in: page.fields[0], of: row) == .failed)
    #expect(host.sent.isEmpty)
  }

  // MARK: Without a connection

  @Test func withoutAConnectionTheRowsSortAndFilterAndNothingIsSent() async throws {
    let host = TrackerRows.dealsHost()
    let (model, _) = try await opened(host)
    host.link = .unreachable
    let asked = host.asked.count
    await model.load()
    let copy = try #require(model.copy)

    model.choice.view = "overdue"
    #expect(copy.shown(model.choice).map(\.id) == [mill, alder])
    #expect(copy.columns(model.choice).map(\.name) == ["firm", "next_step_due"])
    model.choice.view = nil
    model.choice.only = .value(field: "stage", "lead")
    #expect(copy.shown(model.choice).map(\.id) == [lantern, emile])
    model.choice.only = nil
    model.choice.words = "ada"
    #expect(copy.shown(model.choice).map(\.id) == [alder])
    model.choice.words = ""
    model.choice.sort = .init(field: "stage", isDown: false)
    #expect(copy.shown(model.choice).map(\.id) == [lantern, emile, mill, alder])

    let row = try #require(copy.row(alder))
    #expect(model.whyNot(field("stage")) == TrackerWords.offline)
    #expect(await model.save(.string("lead"), in: field("stage"), of: row) == .failed)
    #expect(host.sent.isEmpty)
    #expect(host.asked.count == asked)
  }

  @Test func whatWasDeletedForGoodIsNotShownAgain() async throws {
    let host = TrackerRows.dealsHost()
    let (model, copy) = try await opened(host)
    host.before = { host.change(alder, ["stage": .string("passed")]) }
    let row = try #require(copy.row(alder))
    await model.save(.string("lead"), in: field("stage"), of: row)
    #expect(!model.conflicts(of: alder).isEmpty)
    host.purges += 1
    #expect(model.copy == nil)
    #expect(model.conflicts(of: alder).isEmpty)
    await model.load()
    #expect(model.copy != nil)
  }

  // MARK: Rows

  @Test func emptyStaysLastAndCurrenciesAreNotMixed() async throws {
    let (_, copy) = try await opened(TrackerRows.dealsHost())
    func ids(_ field: String, _ isDown: Bool) -> [RecordId] {
      copy.shown(TrackerChoice(sort: .init(field: field, isDown: isDown))).map(\.id)
    }
    #expect(ids("amount", false) == [lantern, alder, mill, emile])
    #expect(ids("amount", true) == [mill, alder, lantern, emile])
    #expect(ids("next_step_due", false) == [mill, alder, lantern, emile])
    #expect(ids("next_step_due", true) == [alder, mill, lantern, emile])
  }

  @Test func rowsFromOutsideSaySo() async throws {
    let (_, copy) = try await opened(TrackerRows.dealsHost())
    let view = TrackerKit.view(copy, TrackerChoice(), copy.rows)
    guard case .table(let table)? = view.blocks.first else { throw WrongBody() }
    #expect(table.rows.map(\.tag) == [nil, "From outside", "Imported", nil])
    #expect(table.columns.map(\.kind) == [.text, .text, .money, .date, .text])
    #expect(table.rows[0].cells["c4"] == .string("Ada Example"))
    #expect(copy.hasOutside)
    #expect(copy.shown(TrackerChoice(only: .fromOutside)).map(\.id) == [lantern, mill])
    #expect(TrackerWords.note(.untrusted) != nil && TrackerWords.note(.owner) == nil)
  }

  @Test func allPagesAreRead() async throws {
    let host = TrackerRows.dealsHost()
    host.rowsPerPage = 3
    let (_, copy) = try await opened(host)
    #expect(copy.rows.count == 4)
    #expect(copy.unread == 0)
    #expect(host.asked.contains("/trackers/work/pipeline?after=\(mill)"))
  }

  @Test func theSpaceIsFoundByTheRowWhereTwoHaveOneName() async throws {
    let host = TrackerRows.dealsHost()
    host.others = [("personal", "pipeline"), ("personal", "books")]
    let trackers = TrackersModel(host: host)
    // One of this name is not the one that is meant, only because it is the only one.
    #expect(await trackers.space(of: "books", record: nil) == nil)
    #expect(trackers.spaces(of: "books") == ["personal"])
    #expect(await trackers.space(of: "pipeline", record: nil) == nil)
    #expect(await trackers.space(of: "pipeline", record: alder) == "work")
  }

  // MARK: What the owner writes

  @Test func amountsAndNumbersAreReadInOneWayOnly() {
    let (english, german) = (Locale(identifier: "en_US"), Locale(identifier: "de_DE"))
    let amount = field("amount")
    func money(_ text: String, _ locale: Locale, was: String? = nil) -> TrackerEntry.Read {
      TrackerEntry.read(
        text, amount, was: was.map { TrackerRows.money(1, $0) }, locale: locale)
    }
    #expect(money("1,234.50 EUR", english) == .value(TrackerRows.money(123_450, "EUR")))
    #expect(money("1.234,50 eur", german) == .value(TrackerRows.money(123_450, "EUR")))
    #expect(money("-3", english, was: "USD") == .value(TrackerRows.money(-300, "USD")))
    // One way of writing it, in the table and on the page of a row.
    let shownThere = TrackerWords.value(TrackerRows.money(-123_450, "EUR"), amount)
    #expect(shownThere == TrackerMoney(minor: -123_450, currency: "EUR").written())
    #expect(TrackerMoney(minor: 123_450, currency: "EUR").written(english) == "€1,234.50")
    #expect(TrackerMoney(minor: 1_500, currency: "JPY").written(english) == "¥1,500")
    for wrong in ["12", "12.345 EUR", "1.5 JPY", "EUR 1 USD", "12,34 EUR", "many EUR"] {
      guard case .problem = money(wrong, english) else {
        Issue.record("\(wrong) was taken")
        continue
      }
    }
    #expect(money(" ", english) == .value(.null))
    let shown = TrackerEntry.text(TrackerRows.money(123_450, "EUR"), amount, locale: german)
    #expect(money(shown, german) == .value(TrackerRows.money(123_450, "EUR")))

    let site = TrackerField(name: "site", type: .url)
    #expect(
      TrackerEntry.read("https://shop.example/a", site)
        == .value(.string("https://shop.example/a")))
    for wrong in ["javascript:alert(1)", "https://me:pass@shop.example", "shop"] {
      guard case .problem = TrackerEntry.read(wrong, site) else {
        Issue.record("\(wrong) was taken")
        continue
      }
    }
  }

  // MARK: The way there

  @Test func aCardLeadsToItsTable() throws {
    let samples = Samples()
    let table = samples.card(Samples.pipeline)
    let action = try #require(TrackerTablePart.actions(table, CardStatus()).first)
    guard case .open(let surface, let parameters) = action.effect else { throw WrongBody() }
    #expect(surface == TrackerSurface.id)
    #expect(parameters == ["slug": "pipeline", "record": Samples.records[0]])
    let plain = samples.card(.table(TableCard(columns: ["A"], rows: [["b"]])))
    #expect(TrackerTablePart.actions(plain, CardStatus()).isEmpty)
    // Its times name no zone, so it was not made from rows.
    #expect(TripCardPart.actions(samples.card(Samples.trip), CardStatus()).isEmpty)
  }
}

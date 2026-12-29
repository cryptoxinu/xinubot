import CoreGraphics
import Foundation
import ImageIO
import SwiftUI
import Testing
import UniformTypeIdentifiers
import XinuCards
import XinuProtocol
import XinuStore
import XinuSync

@testable import Look
@testable import XinuCardsTesting
@testable import XinuFeatures

/// The states of the table and of the trips as pictures: light and dark, and at the largest letters on the phone.
@MainActor @Suite struct TrackerPictureTests {
  private let stage = Stage(host: HarnessHost(), catalog: Catalog(registrations))

  private func opened(_ host: TrackerFixture, at now: Date = .now) async throws -> TrackerModel {
    let model = TrackerModel(space: "work", slug: host.page.slug, host: host, clock: { now })
    await model.load()
    try #require(model.copy != nil && model.problem == nil)
    return model
  }

  @Test func theTable() async throws {
    let host = TrackerRows.dealsHost()
    let model = try await opened(host)
    try pictures("table") { TrackerPageView(model: model, stage: stage) }
    model.choice.only = .fromOutside
    model.choice.sort = .init(field: "amount", isDown: true)
    await model.settled()
    try pictures("table-chosen") { TrackerPageView(model: model, stage: stage) }
    model.choice = TrackerChoice(words: "nobody")
    await model.settled()
    try pictures("table-no-match") { TrackerPageView(model: model, stage: stage) }
    model.choice = TrackerChoice()
    await model.settled()
    host.link = .unreachable
    try pictures("table-offline") { TrackerPageView(model: model, stage: stage) }
  }

  @Test func theEmptyTable() async throws {
    let empty = TrackerRows.page("pipeline", TrackerRows.dealFields, key: ["firm"], [])
    let model = try await opened(TrackerFixture(empty))
    try pictures("table-empty") { TrackerPageView(model: model, stage: stage) }
  }

  @Test func theRowItsQuestionAndBothValues() async throws {
    let host = TrackerRows.dealsHost()
    let model = try await opened(host)
    let row = try #require(model.copy?.row(TrackerRows.id(2)))
    func page(_ asked: String? = nil) -> TrackerRowPage {
      TrackerRowPage(
        model: model, record: row.id, stage: stage,
        asked: TrackerRows.dealFields.first { $0.name == asked }.map {
          TrackerAsked(field: $0, row: row, purges: host.purges)
        })
    }
    try pictures("row") { page() }
    try pictures("row-stage") { page("stage") }
    try pictures("row-amount") { page("amount") }
    let stageField = try #require(TrackerRows.dealFields.first { $0.name == "stage" })
    host.before = {
      host.change(row.id, ["stage": .string("passed"), "next_step_due": .string("2027-04-01")])
    }
    #expect(await model.save(.string("contacted"), in: stageField, of: row) == .conflict)
    try pictures("row-conflict") { page() }
    let amount = try #require(TrackerRows.dealFields.first { $0.name == "amount" })
    #expect(
      await model.save(TrackerRows.money(9_800_000, "EUR"), in: amount, of: row) == .conflict)
    try pictures("row-two-conflicts") { page() }
  }

  @Test func theRowWithAChangeThatWaits() async throws {
    let host = TrackerRows.dealsHost()
    let model = try await opened(host)
    host.proposals = [
      ProposalRecord(
        id: "prp_1", kind: .trackerField, target: "work/pipeline",
        diff:
          "Lantern Fund: stage\n- lead\n+ meeting\n  From a mail from lantern.example\n  It says: “Shall we meet on Monday?”",
        origin: .untrusted,
        source: .object(["records": .array([.string(TrackerRows.id(2))])]), tainted: true,
        state: .open, createdAt: 1_800_000_000_000)
    ]
    await model.readProposals()
    try pictures("row-waiting") {
      TrackerRowPage(model: model, record: TrackerRows.id(2), stage: stage)
    }
    // One of several rows, with the words about this one, and as an older Mac tells of it.
    for (name, rows) in [("row-waiting-one", true), ("row-waiting-whole", false)] {
      host.proposals = [TrackerAuditTests.both(rows: rows)]
      await model.readProposals()
      try pictures(name) {
        TrackerRowPage(model: model, record: TrackerRows.id(2), stage: stage)
      }
    }
  }

  @Test func theTrips() async throws {
    let (york, lisbon) = ("America/New_York", "Europe/Lisbon")
    let rows = [
      TrackerRows.part(
        1, "flight", "Example Air", service: "EX 412", TrackerRows.time("2027-03-26T21:30", york),
        TrackerRows.time("2027-03-27T09:20", lisbon), from: "New York", to: "Lisbon",
        status: "changed"),
      TrackerRows.part(
        2, "hotel", "Pension Alder", service: "Room to the garden",
        TrackerRows.time("2027-03-27T15:00", lisbon),
        TrackerRows.time("2027-03-29T11:00", lisbon), from: "Lisbon", to: "Lisbon",
        origin: .untrusted),
      TrackerRows.part(
        3, "car", "Example Cars", TrackerRows.time("2027-03-28T01:30", lisbon),
        TrackerRows.time("2027-03-29T18:00", lisbon), from: "Airport desk", to: "Airport desk",
        status: "cancelled"),
      TrackerRows.part(
        4, "flight", "Example Air", service: "EX 415", TrackerRows.time("2027-03-30T12:00", lisbon),
        TrackerRows.time("2027-03-30T15:40", york), from: "Lisbon", to: "New York"),
    ]
    var page = TrackerRows.trips(rows)
    page.gaps = [
      TripGaps(
        trip: "Two cities",
        gaps: [TripGap(date: "29 March", problem: "No room for the night after Pension Alder")])
    ]
    let now = try #require(PlaceTime("2027-03-20T12:00", lisbon)).moment
    let model = try await opened(TrackerFixture(page), at: now)
    try pictures("trips") { TripsPage(model: model, stage: stage) }
    let none = try await opened(TrackerFixture(TrackerRows.trips([])))
    try pictures("trips-empty") { TripsPage(model: none, stage: stage) }
  }

  private func pictures(_ name: String, @ViewBuilder _ page: () -> some View) throws {
    let isPhone = Size.target == Size.touch
    for isLargest in isPhone ? [false, true] : [false] {
      let width: CGFloat = isPhone ? (isLargest ? 320 : 393) : Size.Mac.page
      let height: CGFloat = isPhone ? (isLargest ? 1500 : 852) : Size.Mac.window.height
      for scheme in [ColorScheme.light, .dark] {
        let shown = page().frame(width: width, height: height)
          .environment(\.trackerIsPicture, true)
          .environment(\.avatarsHoldStill, true).environment(\.glassIsSolid, true)
          .environment(\.colorScheme, scheme).environment(\.locale, Locale(identifier: "en_GB"))
          .environment(\.timeZone, .gmt).dynamicTypeSize(isLargest ? .accessibility5 : .large)
        let image = try #require(WindowPicture.take(shown, scheme))
        #expect(image.width == Int(width) && image.height == Int(height))
        // The header alone must not count as a picture of the page.
        let top: CGFloat = isLargest ? 200 : 120
        let below = try #require(
          image.cropping(to: CGRect(x: 0, y: top, width: width, height: height - top)))
        #expect(!CardHarness.isOneColour(below), "\(name)")
        let file =
          "\(isPhone ? "phone" : "mac")-\(isLargest ? "largest" : "usual")-\(scheme == .dark ? "dark" : "light").png"
        Testing.Attachment.record(image, named: "tracker-\(name)-\(file)", as: .png)
        try save(image, page: "tracker-\(name)", file: file)
      }
    }
  }

  private func save(_ image: CGImage, page: String, file: String) throws {
    guard let shelf = LookPicture.Shelf.asked else { return }
    let folder = shelf.folder.appending(path: "screen/XinuFeatures/\(page)")
    try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
    let destination = try #require(
      CGImageDestinationCreateWithURL(
        folder.appending(path: file) as CFURL, UTType.png.identifier as CFString, 1, nil))
    CGImageDestinationAddImage(destination, image, nil)
    try #require(CGImageDestinationFinalize(destination))
  }
}

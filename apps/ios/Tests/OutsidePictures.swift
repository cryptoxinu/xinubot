import Foundation
import Look
import SwiftUI
import Testing
import UIKit
import XinuProtocol
import XinuSigning

@testable import XinuShared

/// How the parts outside the app look, each held against its picture. The system draws the real ones on the Home Screen
/// and the lock screen, so these have only their sizes from there.
@MainActor @Suite struct OutsidePictures {
  private let now = Date(timeIntervalSince1970: 1_798_300_000)
  nonisolated private static let sizes: [DynamicTypeSize] = [.large, .accessibility5]

  private func expectAlike(
    _ view: some View, _ name: String, width: CGFloat? = 393, size: DynamicTypeSize,
    hasField: Bool = false
  ) {
    let name = "\(name)-\(size == .large ? "usual" : "largest")"
    let differs = LookPicture.check(view, name, width: width, size: size, hasField: hasField)
    #expect(differs.isEmpty, "\(differs.joined(separator: "\n"))")
  }

  // MARK: Widgets

  /// The frame that the system puts around a widget.
  private func placed(_ widget: some View, width: CGFloat = 158) -> some View {
    widget.padding(16).frame(width: width, height: 158)
      .background(Tint.raised, in: .rect(cornerRadius: 24))
  }

  private func needs(_ needs: NeedsYou?, asOf: Date? = nil) -> some View {
    placed(
      WidgetFace(needs.map { Dated($0, asOf: asOf ?? now) }, now: now) { NeedsYouFace($0) })
  }

  private func trip(_ trip: NextTrip?) -> some View {
    placed(
      WidgetFace(Dated(TripAhead(next: trip), asOf: now), now: now) { NextTripFace($0, now: now) })
  }

  private func view(_ views: ShownViews, isWide: Bool = false) -> some View {
    placed(
      WidgetFace(Dated(views, asOf: now), now: now) { KeptViewFace($0, isWide: isWide) },
      width: isWide ? 338 : 158)
  }

  @Test(arguments: sizes) func needsYou(_ size: DynamicTypeSize) {
    let (poppy, atlas) = (ShownBot.poppy, ShownBot.atlas)
    let scout = ShownBot(slug: "scout", name: "Scout of the long name", look: nil)
    expectAlike(
      VStack(spacing: 22) {
        HStack(spacing: 22) {
          needs(NeedsYou(entries: [.init(bot: poppy, kind: .approval)]))
          needs(.example)
        }
        HStack(spacing: 22) {
          needs(
            NeedsYou(
              entries: [
                .init(bot: poppy, kind: .approval), .init(bot: scout, kind: .draft),
                .init(bot: atlas, kind: .question),
              ], hasOthers: true))
          needs(NeedsYou(entries: []))
        }
        HStack(spacing: 22) {
          needs(.example, asOf: now.addingTimeInterval(-7 * 60 * 60))
          needs(nil)
        }
      }.padding(16), "widget-needs", size: size)
  }

  @Test(arguments: sizes) func nextTrip(_ size: DynamicTypeSize) {
    let start = now.addingTimeInterval(26 * 60 * 60)
    expectAlike(
      HStack(spacing: 22) {
        trip(NextTrip(kind: "flight", start: start, zone: "GMT", hasTime: true, place: "Lisbon"))
        trip(
          NextTrip(
            kind: "hotel", start: start, zone: "GMT", hasTime: false,
            place: "Guesthouse of the old harbour"))
        trip(nil)
      }.padding(16), "widget-trip", width: 550, size: size)
  }

  @Test(arguments: sizes) func keptView(_ size: DynamicTypeSize) {
    expectAlike(
      VStack(spacing: 22) {
        HStack(spacing: 22) {
          view(.example)
          view(ShownViews(views: []))
        }
        view(.example, isWide: true)
        view(ShownViews(views: []), isWide: true)
      }.padding(16), "widget-view", size: size)
  }

  /// The owner's own picture of a bot, which the app laid beside the files, in every place that shows a bot.
  @Test(arguments: sizes) func botWithAPicture(_ size: DynamicTypeSize) throws {
    let folder = SharedFolder(
      root: FileManager.default.temporaryDirectory.appending(path: UUID().uuidString))
    defer { try? FileManager.default.removeItem(at: folder.root) }
    let side = CGSize(width: 96, height: 96)
    let photo = UIGraphicsImageRenderer(size: side).pngData { page in
      UIColor.systemOrange.setFill()
      page.fill(CGRect(origin: .zero, size: side))
      UIColor.systemIndigo.setFill()
      page.cgContext.fillEllipse(in: CGRect(x: 28, y: 20, width: 40, height: 40))
      page.fill(CGRect(x: 20, y: 64, width: 56, height: 32))
    }
    let digest = sha256Hex(photo)
    try folder.keep(photo, as: digest)
    let bot = ShownBot(
      slug: "poppy", name: "Poppy",
      look: BotLook(shape: "egg", colour: "tomato", picture: digest, small: digest))
    let views = ShownViews(views: [
      .init(id: "1", title: "Dinners this week", bot: bot, thread: "", card: "")
    ])
    expectAlike(
      VStack(spacing: 22) {
        HStack(spacing: 22) {
          needs(NeedsYou(entries: [.init(bot: bot, kind: .approval)]))
          needs(
            NeedsYou(entries: [.init(bot: bot, kind: .draft), .init(bot: .atlas, kind: .question)]))
        }
        view(views, isWide: true)
        view(views)
      }.padding(16).environment(\.pictureFolder, folder), "widget-picture", size: size)
  }

  // MARK: A followed run

  @Test(arguments: sizes) func followed(_ size: DynamicTypeSize) {
    func state(_ name: RunState, _ done: Int, of total: Int? = nil)
      -> TaskActivityAttributes
      .ContentState
    { .init(state: name.rawValue, stepsDone: done, stepsTotal: total, asOf: now) }
    func locked(_ state: TaskActivityAttributes.ContentState, isStale: Bool = false) -> some View {
      LockedTask(state, isStale: isStale).frame(width: 361)
        .background(Tint.raised, in: .rect(cornerRadius: 24))
    }
    func island(_ state: TaskActivityAttributes.ContentState) -> some View {
      HStack(spacing: 12) {
        TaskSign(state)
        IslandTask(state, isStale: false)
      }
      .padding(20).frame(width: 361).background(.black, in: .rect(cornerRadius: 40))
      .environment(\.colorScheme, .dark)
    }
    expectAlike(
      VStack(spacing: 16) {
        locked(state(.running, 3))
        locked(state(.running, 3, of: 5))
        locked(state(.needsOwner, 4))
        locked(state(.running, 4), isStale: true)
        locked(state(.succeeded, 6))
        locked(state(.failed, 2))
        island(state(.running, 3))
        island(state(.needsOwner, 4))
      }.padding(16), "followed", size: size)
    func call(_ state: TaskActivityAttributes.ContentState, isStale: Bool = false) -> some View {
      LockedTask(state, isStale: isStale, who: "Harbour Kitchen") { TakeOverFace() }
        .frame(width: 361).background(Tint.raised, in: .rect(cornerRadius: 24))
    }
    expectAlike(
      VStack(spacing: 16) {
        call(state(.running, 0))
        call(state(.needsOwner, 0))
        call(state(.running, 0), isStale: true)
        call(state(.succeeded, 0))
      }.padding(16), "followed-call", size: size)
  }

  /// The lock screen cuts an activity off at 160 points, and the button stands at the end of it.
  @Test(arguments: DynamicTypeSize.allCases)
  func aCallIsSeenWholeOnTheLockScreen(_ size: DynamicTypeSize) throws {
    let cases: [(RunState, Bool)] = [(.running, false), (.needsOwner, false), (.running, true)]
    for (name, isStale) in cases {
      let state = TaskActivityAttributes.ContentState(
        state: name.rawValue, stepsDone: 0, stepsTotal: nil, asOf: now)
      let card = LockedTask(state, isStale: isStale, who: "Harbour Kitchen") { TakeOverFace() }
      let renderer = ImageRenderer(content: card.frame(width: 361).dynamicTypeSize(size))
      let height = try #require(renderer.uiImage).size.height
      #expect(height <= 160, "\(name.rawValue), \(isStale ? "stale" : "fresh")")
    }
  }

  // MARK: The share menu

  @Test(arguments: sizes) func sharePage(_ size: DynamicTypeSize) throws {
    let link = try #require(URL(string: "https://market.example/stalls/saturday"))
    let things: [SharedItem] = [
      .file(name: "Market.jpeg", type: "image/jpeg", path: "1"), .link(link),
      .text("Open from eight until two. Bring your own bags, and come early for the bread."),
    ]
    func page(_ step: ShareStep, comment: String = "", left: [String] = []) -> some View {
      SharePage(
        step: step, items: things, left: left, comment: .constant(comment), save: {}, close: {}
      ).frame(height: 640)
    }
    expectAlike(page(.ready), "share-page", size: size, hasField: true)
    expectAlike(
      page(
        .ready, comment: "Can we go here on Saturday?",
        left: ["A file is larger than 50 MB. It was left out."]),
      "share-page-written", size: size, hasField: true)
    expectAlike(page(.saved), "share-page-saved", size: size, hasField: true)
    expectAlike(
      page(.failed("Open Xinu Bot once and pair it. Then you can share to it.")),
      "share-page-failed", size: size, hasField: true)
  }

  /// The way into the vault. It is not there while `SharesToVault` is off.
  @Test(arguments: sizes) func sharePageForTheVault(_ size: DynamicTypeSize) throws {
    func page(_ step: ShareStep) -> some View {
      SharePage(
        step: step, items: [.file(name: "Card.jpeg", type: "image/jpeg", path: "1")], left: [],
        comment: .constant(""), save: {}, vault: { _ in }, close: {}
      ).frame(height: 640)
    }
    expectAlike(page(.ready), "share-page-vault", size: size, hasField: true)
    expectAlike(page(.place), "share-page-place", size: size, hasField: true)
    expectAlike(page(.locked), "share-page-locked", size: size, hasField: true)
  }
}

import Foundation
import Look
import SwiftUI
import Testing
import XinuCards
import XinuCardsTesting
import XinuProtocol

@testable import XinuFeatures

/// The list that a purge begins with: words for what it holds, a tick for what is not sure, and what gets signed.
@MainActor @Suite struct PurgeTests {
  nonisolated private static let sizes: [DynamicTypeSize] =
    Size.target == Size.touch ? [.large, .accessibility5] : [.large]
  private static let now = Date(timeIntervalSince1970: 1_798_000_000)

  @Test func onlyWhatIsTickedGoesAlong() async throws {
    let host = HarnessHost()
    host.answers[PurgeList.path(["drf_1"])] = Data(Samples.purge.utf8)
    let list = try JSONDecoder().decode(
      PurgeList.self, from: await host.read(PurgeList.path(["drf_1"])))
    #expect(list.refs(["drf_1"], ticked: []) == ["drf_1"])
    #expect(
      list.refs(["drf_1"], ticked: ["home:a:2", "msg_1"]) == ["drf_1", "msg_1", "home:a:2"])
    // What is on no list is not signed.
    #expect(list.refs(["drf_1"], ticked: ["msg_9"]) == ["drf_1"])
  }

  @Test func eachThingHasANameAndADay() throws {
    let list = try JSONDecoder().decode(PurgeList.self, from: Data(Samples.purge.utf8))
    let names = (list.items + list.places + list.mayHold).map { $0.name(now: Self.now) }
    #expect(names.first == "Draft to Kim Aster, \(day(list.items[0].at))")
    #expect(names.contains("A line in week.md"))
    for name in names { #expect(!name.contains("_") && !name.contains("draftId"), "\(name)") }
  }
  private func day(_ at: Millis) -> String {
    Date(millis: at).formatted(.dateTime.day().month(.wide))
  }

  @Test func theLimitsAreSaidInWordsAndNothingIsDeletedEverywhere() throws {
    let list = try JSONDecoder().decode(PurgeList.self, from: Data(Samples.purge.utf8))
    let said = list.limits.joined(separator: " ")
    #expect(list.limits.count == Set(list.limits).count)
    #expect(said.contains("Sent folder") && said.contains("backups"))
    #expect(!said.contains("_") && !said.lowercased().contains("everywhere"))
  }

  /// A purge cannot look into the disk of the bot's own Mac, so the sheet says that, and where it is deleted.
  @Test func theBotsOwnMacIsNamedAsNotSearched() throws {
    let sample = Samples.purge.replacing(#""provider_logs""#, with: #""provider_logs", "own_mac""#)
    let list = try JSONDecoder().decode(PurgeList.self, from: Data(sample.utf8))
    let said = try #require(list.limits.first { $0.contains("own Mac") })
    #expect(said.contains("was not searched") && said.contains("Xinu Host"))
  }

  /// The Mac cannot delete in Apple Health, nor on a device that it cannot reach.
  @Test func whatADeletionOfTheDailyNumbersDoesNotReach() throws {
    let sample = Samples.purge.replacing(
      #""provider_logs""#, with: #""apple_health", "silent_devices""#)
    let list = try JSONDecoder().decode(PurgeList.self, from: Data(sample.utf8))
    #expect(list.limits.contains { $0.contains("Apple Health on your iPhone stays there") })
    #expect(list.limits.contains { $0.contains("until it connects again") })
  }

  @Test func theSheetForTheSignatureShowsNoIds() {
    let purge = OwnerBody.purge(
      OwnerPurge(expiresAt: 0, epoch: 1, deviceId: "", nonce: "", refs: ["drf_1", "home:a:2"]))
    #expect(
      OwnerWords.fields(purge).map(\.value) == ["The 2 things you picked on the list before this"])
  }

  @Test func theSheetIsRegistered() {
    #expect(Catalog(registrations).hasSurface(PurgeSurface.id))
  }

  @Test(arguments: Self.sizes) func theListLooksAsItShould(size: DynamicTypeSize) throws {
    let list = try JSONDecoder().decode(PurgeList.self, from: Data(Samples.purge.utf8))
    let page = VStack(spacing: Space.page) {
      PurgePage(list: list, now: Self.now, ticked: .constant(["msg_1", "home:a:2"]))
      PurgeFoot(canPurge: true, close: {}, purge: {})
    }
    .padding(Space.page).background(Tint.raised)
    let problems = LookPicture.check(
      page, "purge-\(size == .large ? "usual" : "largest")", size: size)
    #expect(problems.isEmpty, "\(problems.joined(separator: "\n"))")
  }

  /// A draft whose reader is guessed and whose address may be somebody known, before and after the tap on "Change".
  @Test(arguments: Self.sizes) func theQuestionsOfADraft(size: DynamicTypeSize) throws {
    let samples = Samples(now: Self.now)
    let body = Samples.askingDraft
    let model = try DraftModule.model(samples.card(body))
    let page = VStack(alignment: .leading, spacing: Space.xl) {
      CardFrame(
        card: samples.card(body), status: CardStatus(now: Self.now),
        bot: BotFace(slug: "poppy", name: "Poppy", shape: .egg, colour: .tomato),
        stage: Stage(host: HarnessHost(), catalog: Catalog(registrations)))
      if let reader = model.reader {
        ReaderQuestion(reader: reader, isChoosing: true) { _, _ in }
          .padding(.horizontal, Space.l)
      }
    }
    let problems = LookPicture.check(
      page.padding(Space.l), "people-\(size == .large ? "usual" : "largest")", size: size)
    #expect(problems.isEmpty, "\(problems.joined(separator: "\n"))")
  }
}

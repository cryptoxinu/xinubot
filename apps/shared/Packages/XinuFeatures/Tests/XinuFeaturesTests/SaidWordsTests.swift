#if os(macOS)
  import Foundation
  import Look
  import SwiftUI
  import Testing
  import XinuCardsTesting
  import XinuProtocol
  import XinuVerify

  @testable import XinuCards
  @testable import XinuFeatures

  /// Words by which the owner decides, as VoiceOver reads them. A picture does not tell one changed word from another.
  @MainActor @Suite struct SaidWordsTests {
    private static let now = Date(timeIntervalSince1970: 1_798_800_000)
    private let samples = Samples(now: Self.now)

    private func heard(_ body: CardRecord.Body, state: CardState = .open, on stage: Stage)
      -> [String]
    {
      Heard(
        CardFrame(
          card: samples.card(body, state: state), status: CardStatus(state: state, now: Self.now),
          bot: BotFace(slug: "poppy", name: "Poppy", shape: .egg, colour: .tomato), stage: stage)
      ).words
    }

    @Test func anExpiredApprovalLeadsWithItsStateAndDoesNotAskForApproval() throws {
      let stage = Stage(host: HarnessHost(), catalog: Catalog(registrations))
      let open = heard(samples.approval(), on: stage).joined(separator: "\n")
      #expect(open.contains("Needs you") && open.contains("Create this event?"))
      let expired = heard(samples.approval(expiresIn: -60), state: .expired, on: stage)
        .joined(separator: "\n")
      let heading = try #require(expired.range(of: "Request expired"))
      let event = try #require(expired.range(of: "Dinner with Mara"))
      #expect(heading.lowerBound < event.lowerBound)
      #expect(!expired.contains("Needs you") && !expired.contains("Create this event?"))
      #expect(expired.contains("Nothing was done.") && expired.contains("Ask again"))
    }

    @Test func aRenewalNamesTheActualTermsAndTheNewEnd() throws {
      let stage = Stage(host: HarnessHost(), catalog: Catalog(registrations))
      let body = samples.mandates[8]
      let model = try MandateModule.model(samples.card(body))
      let offer = try #require(model.offers.first)
      let end = Date(millis: offer.sheet.notAfter).formatted(date: .abbreviated, time: .shortened)
      let words = heard(body, on: stage).joined(separator: "\n")
      #expect(words.contains("Send a message") && words.contains("me@example.com"))
      #expect(
        words.contains("Act on a website") && words.contains("xn--pple-43d.example")
          && !words.contains("https://"))
      #expect(words.contains("without asking until \(end)"))
      #expect(words.contains("Renew permission") && words.contains("End permission"))
    }

    @Test func aShorterTermKeepsItsOwnEndOnTheRenewal() {
      let stage = Stage(host: HarnessHost(), catalog: Catalog(registrations))
      var term = samples.mailTerm
      term.notAfter = samples.at(minutes: 60)
      let body = samples.mandate([samples.sheet([term, samples.mailTerm], why: .renewal)])
      let words = heard(body, on: stage).joined(separator: "\n")
      let end = Date(millis: term.notAfter).formatted(date: .abbreviated, time: .shortened)
      #expect(words.contains("Until \(end)"))
      #expect(words.contains("Not now") && !words.contains("End permission"))
      let only = samples.mandate([samples.sheet([term], why: .renewal)])
      #expect(heard(only, on: stage).contains { $0.contains("without asking until \(end)") })
    }

    @Test func aLostSignInSaysWhichOneItIs() {
      let stage = Stage(host: HarnessHost(), catalog: Catalog(registrations))
      let names = SignInNames.on(stage)
      let before = heard(Samples.signIn, on: stage)
      #expect(before.contains { $0.contains("One of your sign-ins") }, "\(before)")
      names.known = ["acc_openai": "ChatGPT plan"]
      let words = heard(Samples.signIn, on: stage)
      #expect(words.contains { $0.contains("ChatGPT plan") }, "\(words)")
      #expect(words.contains { $0.contains("The sign-in expired") }, "\(words)")
    }

    @Test func toGoOnToAStrangeAddressSaysSo() {
      func foot(_ all: [String]) -> [String] {
        Heard(LookAlikeSheet(all.compactMap(StrangeAddress.init), close: {}, insist: {}).foot).words
      }
      let people = ["mara@xn--pypal-4ve.example", "jo@m\u{00FC}ller.example"]
      #expect(foot(people).contains { $0.contains("Go on, the addresses are right") })
      #expect(foot([people[0]]).contains { $0.contains("Go on, the address is right") })
      #expect(foot(["m\u{00FC}ller.example"]).contains { $0.contains("Go on, the site is right") })
      #expect(foot(people).contains { $0.contains("Do not go on") })
    }

    @Test func aRequestThatDoesNotMatchSaysThatItCannotBeApproved() {
      let stage = Stage(host: HarnessHost(), catalog: Catalog(registrations))
      let words = [samples.mandates[8], samples.mandates[5]].flatMap { heard($0, on: stage) }
      #expect(
        words.contains {
          $0.contains("Something in this request does not match, so you cannot approve it")
        }, "\(words)")
    }

    /// The same sentence is read on the phone, which is no Mac.
    @Test func whatIsDeletedGoesFromTheMacOfTheOwner() throws {
      let list = try JSONDecoder().decode(PurgeList.self, from: Data(Samples.purge.utf8))
      let words = Heard(PurgePage(list: list, now: Self.now, ticked: .constant([]))).words
      #expect(words.contains { $0.contains("It goes from your Mac") }, "\(words)")
      #expect(!words.contains { $0.contains("this Mac") }, "\(words)")
    }
  }
#endif

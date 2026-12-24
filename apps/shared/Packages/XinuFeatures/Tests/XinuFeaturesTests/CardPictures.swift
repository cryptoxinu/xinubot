import Foundation
import Look
import SwiftUI
import Testing
import XinuCardsTesting
import XinuProtocol

@testable import XinuCards
@testable import XinuFeatures

/// The cards beside the pictures of them in `Pictures`. How to take them anew stands at `LookPicture`.
@MainActor @Suite struct CardPictures {
  private static let now = Date(timeIntervalSince1970: 1_798_800_000)
  private let samples = Samples(now: Self.now)
  private let poppy = BotLook(slug: "poppy", name: "Poppy", shape: .egg, colour: .tomato)

  private struct Shown {
    let body: CardRecord.Body
    var state = CardState.open
  }

  /// Text on the Mac has one size.
  nonisolated private static let sizes: [DynamicTypeSize] =
    Size.target == Size.touch ? [.large, .accessibility5] : [.large]

  private func expectAlike(_ name: String, _ size: DynamicTypeSize, _ cards: [Shown]) {
    let stage = Stage(host: HarnessHost(), catalog: Catalog(registrations))
    let page = VStack(alignment: .leading, spacing: Space.l) {
      ForEach(Array(cards.enumerated()), id: \.offset) { _, shown in
        CardFrame(
          card: samples.card(shown.body, state: shown.state),
          status: CardStatus(state: shown.state, now: Self.now), bot: poppy, stage: stage)
      }
    }
    let problems = LookPicture.check(
      page.padding(Space.l), "\(name)-\(size == .large ? "usual" : "largest")", size: size)
    #expect(problems.isEmpty, "\(problems.joined(separator: "\n"))")
  }

  @Test(arguments: Self.sizes) func whatABotShows(size: DynamicTypeSize) {
    expectAlike(
      "shown", size,
      [Shown(body: Samples.text("Both fit your dates.")), Shown(body: Samples.file)])
  }

  @Test(arguments: Self.sizes) func whatABotWorksOn(size: DynamicTypeSize) {
    expectAlike("work", size, [Shown(body: Samples.progress)])
  }

  @Test(arguments: Self.sizes) func whatABotAsks(size: DynamicTypeSize) {
    expectAlike(
      "asked", size,
      [Shown(body: Samples.question), Shown(body: Samples.signIn), Shown(body: Samples.draft())])
  }

  @Test(arguments: Self.sizes) func whatIsSigned(size: DynamicTypeSize) {
    expectAlike(
      "signed", size,
      [
        Shown(body: samples.approval()),
        Shown(body: samples.approval(expiresIn: -60), state: .expired),
        Shown(body: samples.renewal()),
      ])
  }

  @Test(arguments: Self.sizes) func whatTheAppSays(size: DynamicTypeSize) {
    expectAlike(
      "said", size, [Shown(body: Samples.notice()), Shown(body: Samples.proposal())])
  }
}

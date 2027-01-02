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
  private let poppy = BotFace(slug: "poppy", name: "Poppy", shape: .egg, colour: .tomato)

  private struct Shown {
    let body: CardRecord.Body
    /// A caption outside the card when the picture compares independent examples.
    var example: String?
    var state = CardState.open
    /// Its answer waited through a new pairing.
    var held: String?
    var heldWords: String?
  }

  /// The Mac grows by its own factor, which its window tests draw.
  nonisolated private static let sizes: [DynamicTypeSize] =
    Size.target == Size.touch ? [.large, .accessibility5] : [.large]

  private func expectAlike(
    _ name: String, _ size: DynamicTypeSize, _ cards: [Shown], hasMenu: Bool = false
  ) {
    let stage = Stage(host: HarnessHost(), catalog: Catalog(registrations))
    // As the Mac answers, which a picture does not wait for.
    let names = SignInNames.on(stage)
    names.known = ["acc_openai": "ChatGPT plan"]
    defer { withExtendedLifetime(names) {} }
    let page = VStack(alignment: .leading, spacing: Space.l) {
      ForEach(Array(cards.enumerated()), id: \.offset) { _, shown in
        if let example = shown.example {
          Text(verbatim: example).font(Letters.second.semibold).foregroundStyle(Tint.text2)
        }
        CardFrame(
          card: samples.card(shown.body, state: shown.state),
          status: CardStatus(
            state: shown.state, outbox: shown.held == nil ? nil : .held, held: shown.held,
            heldWords: shown.heldWords, now: Self.now),
          bot: poppy, stage: stage)
      }
    }
    let problems = LookPicture.check(
      page.padding(Space.l), "\(name)-\(size == .large ? "usual" : "largest")", size: size,
      hasMenu: hasMenu)
    #expect(problems.isEmpty, "\(problems.joined(separator: "\n"))")
  }

  @Test(arguments: Self.sizes) func whatABotShows(size: DynamicTypeSize) {
    expectAlike(
      "shown", size, [Shown(body: Samples.places), Shown(body: Samples.file)], hasMenu: true)
  }

  @Test(arguments: Self.sizes) func whatABotHandsOverForNotes(size: DynamicTypeSize) {
    expectAlike("for_notes", size, [Shown(body: Samples.forNotes)])
  }

  @Test(arguments: Self.sizes) func whatABotWorksOn(size: DynamicTypeSize) {
    expectAlike("work", size, [Shown(body: Samples.progress)])
  }

  /// Steps that wait, failed and were left out, each with what helps.
  @Test(arguments: Self.sizes) func whatABotWaitsFor(size: DynamicTypeSize) {
    expectAlike("waits", size, [Shown(body: Samples.waitingProgress)])
  }

  @Test(arguments: Self.sizes) func anAnswerFromBefore(size: DynamicTypeSize) {
    expectAlike(
      "held", size,
      [Shown(body: Samples.question, held: "one", heldWords: "The one at 8:12, direct")])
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

  /// What a bot would use out of the vault: a login at its site, and a key at a place that only looks like its own.
  @Test(arguments: Self.sizes) func whatIsUsedOfTheVault(size: DynamicTypeSize) {
    let words = "Sign in with the login that you keep for this site"
    let request = "GET https://api.examp1e.org/v1/me"
    let service = ServicePlace(origin: "https://api.examp1e.org", field: "x-key")
    let signIn = VaultUseShown(
      item: "itm_1", version: 3, kind: .login, title: "First Example Bank",
      hint: VaultHint(user: "sam@example.com"), fields: ["user", "password"],
      place: .site(SitePlace(origin: "https://bank.example")),
      offer: VaultWord(body: "{}", signature: ""))
    let key = VaultUseShown(
      item: "itm_2", version: 1, kind: .key, title: "Robot service", hint: VaultHint(),
      fields: ["key"], place: .service(service),
      keptFor: [.service(ServicePlace(origin: "https://api.example.org", field: "x-key"))],
      offer: VaultWord(body: "{}", signature: ""))
    expectAlike(
      "vault_use", size,
      [
        Shown(body: use(signIn, by: ("sign_in", "sign_in"), words), example: "A login"),
        Shown(body: use(key, by: ("vault", "use"), request), example: "At another place"),
      ])
  }
  private func use(
    _ shown: VaultUseShown, by tool: (String, String), _ payload: String
  ) -> CardRecord.Body {
    let content = samples.action(
      tool: tool.0, operation: tool.1,
      target: [
        "item": .string(shown.item), "version": .integer(Int64(shown.version)),
        "fields": .array(shown.fields.map { .string($0) }),
        "place": .object(Samples.object(shown.place)),
      ], payload: payload)
    var body = samples.approval(
      "act_1", content, payload: payload, rule: "", floor: true, choices: [.once, .deny],
      expiresIn: 5)
    if case .approval(var card) = body {
      card.vault = shown
      body = .approval(card)
    }
    return body
  }

  @Test(arguments: Self.sizes) func whatABotMayDoAlone(size: DynamicTypeSize) {
    expectAlike(
      "alone", size,
      [
        // Without a sum or a time, which each region writes its own way.
        Shown(body: samples.mandate([samples.sheet([samples.mailTerm], everyday: true)])),
        Shown(body: samples.mandates[8]), Shown(body: samples.mandates[5]),
      ])
  }

  /// Without the time and the price of a call, which each region writes its own way.
  @Test(arguments: Self.sizes) func whoIsCalled(size: DynamicTypeSize) {
    expectAlike(
      "call", size,
      [
        Shown(body: samples.call(.number), example: "Before a sheet"),
        Shown(body: samples.callToSign(), example: "To be signed"),
        Shown(
          body: samples.call(.over) {
            ($0.outcome, $0.said) = (.done, "They answered. They have a table at 19:30.")
          }, example: "Afterwards"),
      ])
  }

  /// A better way that a bot proposes: one that changes, one with a program from elsewhere, and one that ends.
  @Test(arguments: Self.sizes) func whatABotWouldDoBetter(size: DynamicTypeSize) {
    let program = ProposedProgram(path: "scripts/sort.sh", trial: .ended, exitCode: 0)
    expectAlike(
      "better", size,
      [
        Shown(body: Samples.betterWay()),
        Shown(body: Samples.betterWay(pasted: ["A web page"], programs: [program])),
        Shown(body: Samples.betterWay(becomes: .off)),
      ])
  }

  @Test(arguments: Self.sizes) func whatWasDoneAtHome(size: DynamicTypeSize) {
    let until = Self.now.millis + 600_000
    expectAlike(
      "house", size,
      [
        Shown(
          body: Samples.house(until: until, ask: Samples.askDo), example: "Before confirmation"),
        Shown(body: Samples.house(until: until), example: "After the lights turn off"),
        Shown(
          body: Samples.house(until: until, ask: Samples.askWhich), example: "A separate choice"),
      ])
  }

  /// The owner’s orders and a suggestion by the bot.
  @Test(arguments: Self.sizes) func whatIsSignedAtHome(size: DynamicTypeSize) {
    let now = HouseSetting(ability: .target, value: .integer(210))
    let warm = HouseSetting(ability: .target, value: .integer(280))
    expectAlike(
      "house-open", size,
      [
        Shown(body: Samples.opening(ordered: true), example: "The owner asks to unlock"),
        Shown(
          body: Samples.opening(
            "Heating", .thermostat, icon: "climate", now: now, to: warm,
            line: "Heating is set to stay between 16° and 25°. Set 28° once?", ordered: true),
          example: "Beyond the limits"),
        Shown(
          body: Samples.opening(
            line: "Unlock the front door? You chose Never, so this applies only once.",
            ordered: true),
          example: "One order over Never"),
        Shown(body: Samples.opening(), example: "The bot suggests it"),
      ])
  }

  /// What the owner asked for, and what the house noticed and offers.
  @Test(arguments: Self.sizes) func aRuleForTheHouse(size: DynamicTypeSize) {
    let overlap = "“Evening light” sets Hall light too."
    expectAlike(
      "house-rules", size,
      [
        Shown(
          body: Samples.rule(presence: .untold, overlaps: [overlap]), example: "Asked for"),
        Shown(body: Samples.rule(offer: Samples.offerOfRule), example: "Offered"),
        Shown(body: Samples.rule(presence: .told), example: "Turned on", state: .resolved),
      ], hasMenu: true)
  }

  /// Without a time that is missing, which each region writes its own way.
  @Test(arguments: Self.sizes) func whatCameIn(size: DynamicTypeSize) {
    expectAlike(
      "digest", size,
      [
        Shown(body: samples.digest(leftOut: 3), example: "Example with mail"),
        Shown(body: samples.digest("Nothing needs you", []), example: "Example with no mail"),
      ])
  }

  @Test(arguments: Self.sizes) func whatTheAppSays(size: DynamicTypeSize) {
    expectAlike(
      "said", size, [Shown(body: Samples.notice()), Shown(body: Samples.proposal())])
  }

  /// A post on X: one that can be sent, a series that stopped at a doubt, and an answer that only the owner can post.
  @Test(arguments: Self.sizes) func whatGoesOnX(size: DynamicTypeSize) {
    let action = "act_01JZ0000000000000000000001"
    let mara = XAnswered(postId: "12", author: "mara_lind", text: "When do you open?")
    let series = Samples.onX(
      ["The garden opens on Friday.", "Bring boots, the lower path is wet.", "See you there."],
      states: [.stands, .unknown("unknown"), .waits], action: action,
      settles: Settles(actionId: action))
    expectAlike(
      "x", size,
      [
        Shown(body: Samples.onX(), example: "One post"),
        Shown(body: series, example: "A series that stopped"),
        Shown(
          body: Samples.onX(["At nine."], replyTo: mara, canSend: .copyOnly, byHand: .x),
          example: "An answer"),
        Shown(body: Samples.onX(mustLook: true), example: "After a restore"),
      ])
  }
}

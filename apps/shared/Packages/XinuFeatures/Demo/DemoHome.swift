#if DEBUG
  import Foundation
  import XinuProtocol
  import XinuSync

  /// The files of the invented owner.
  enum DemoHome {
    static func files(_ bots: [BotRecord], now: Date) -> FakeHome {
      let ago = { (days: Double) in (now - days * 24 * 60 * 60).millis }
      var home = FakeHome()
      home.ship(HomePath.audiences, audiences)
      home.ship(
        HomePath.card("owner-chat"),
        card("To you", "casual", "How a bot talks with its owner. The answer first."))
      home.ship(
        HomePath.card("personal-neutral"),
        card("Everybody else", "neutral", "Friendly and short, to somebody the owner hardly knows.")
      )
      home.ship(
        HomePath.card("work-team"),
        card("To the team", "business", "Straight to the point. A question is asked as a question.")
      )
      home.ship(
        HomePath.card("work-neutral"),
        card("Work, everybody else", "neutral", "Polite, with a greeting and a clear ask."))

      home.write(HomePath.profile, "", at: ago(90), verb: "create")
      home.write(HomePath.standing, "", at: ago(90), verb: "create")
      home.write(
        HomePath.profile,
        "I run a small studio for posters and books.\nI live by the lake with two cats.\n",
        at: ago(40))
      home.write(
        HomePath.standing, "Answer in English.\nNever plan anything on Thursday evenings.\n",
        at: ago(37))
      home.write(
        HomePath.standing, "Answer in English.\nKeep Thursday evenings free.\nPrices in euros.\n",
        at: ago(3), by: "bot:poppy", verb: "accept")
      home.write(
        HomePath.card("personal-friend"),
        card("To friends", "close", "Warm and quick, as if we had just spoken."), at: ago(20))
      for (day, kind, text) in [
        (12.0, "mail-new", "Hey Sam, are we still on for Saturday? I bring the bread."),
        (9.0, "mail-reply", "Ha, yes! Seven is perfect. See you there"),
        (4.0, "mail-reply", "No worries at all, let us just do next week instead"),
      ] {
        home.write(
          "\(HomePath.exemplars("personal-friend"))/\(kind)/own-\(Int(day)).md",
          "---\nchannel: mail\naudience: friend\nsource: owner_written\ndate: '2026-04-0\(Int(day) % 9 + 1)'\n---\n\(text)\n",
          at: ago(day))
      }
      for bot in bots {
        home.write(HomePath.settings(bot.slug), settings(bot), at: ago(60), verb: "create")
        home.write(
          HomePath.soul(bot.slug), "Calm and exact. Says what it does not know.\n", at: ago(60),
          verb: "create")
        for space in bot.spaces {
          home.write(
            HomePath.memory(bot.slug, space), "The owner likes short lists.\n", at: ago(30),
            by: "bot:\(bot.slug)")
        }
      }
      return home
    }

    private static func settings(_ bot: BotRecord) -> String {
      """
      name: \(bot.name)
      look: { shape: \(bot.look?.shape ?? "bloom"), colour: \(bot.look?.colour ?? "honey") }
      role: Helps with what comes up
      # What it may use stands below.
      spaces: [\(bot.spaces.joined(separator: ", "))]
      primary: \(bot.primary)

      """
    }

    private static func card(_ name: String, _ register: String, _ text: String) -> String {
      """
      ---
      name: \(name)
      register: \(register)
      features:
        sentence_words: [5, 16]
        contractions: always
        greeting: []
        sign_off: []
        exclamations: 0
        semicolons: no
        dashes: no
        ellipses: no
        lists: yes
        emoji: rare
        end_stop: mixed
        capitals: standard
      banned: [circle back, touch base]
      ---
      \(text)

      """
    }

    private static let audiences = """
      # Who somebody can be to the owner, and the voice for each of them.
      audiences:
        - slug: colleague
          description: Somebody who works with the owner
          words: [colleague, teammate, boss]
        - slug: family
          description: Family, by blood or by marriage
          words: [mother, father, sister]
        - slug: friend
          description: A friend, or somebody the owner lives with
          words: [friend, buddy, flatmate]
      map:
        - { space: work, channel: '*', audience: colleague, voice: work-team }
        - { space: personal, channel: '*', audience: friend, voice: personal-friend }
        - { space: personal, channel: '*', audience: family, voice: personal-friend }
      defaults:
        work: work-neutral
        personal: personal-neutral

      """
  }
#endif

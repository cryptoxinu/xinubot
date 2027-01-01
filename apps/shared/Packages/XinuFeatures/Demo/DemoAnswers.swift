#if DEBUG
  import Foundation
  import XinuFeatures
  import XinuProtocol
  import XinuSync

  /// Answers like a bot: it works for a moment, then writes piece by piece. A few words of the owner make the daemon do
  /// what a UI test needs.
  struct DemoAnswers: Sendable {
    let pace: Duration

    private static let troubles: [String: @Sendable (FakeDaemon) async -> Void] = [
      "off": {
        $0.way.change(to: .noInternet)
        await $0.turn { $0.unreachable = .noInternet }
        await $0.cut()
      },
      "impostor": {
        await $0.turn { $0.impostor = true }
        await $0.cut()
      },
      "revoke": { await $0.revoke() },
      "revoke unsigned": { await $0.revoke(signed: false) },
    ]

    private static let long = """
      Good question. Here is how I would do it.

      ## The short version

      Take the **8:12**. It is direct, it leaves from the near platform, and you arrive before the shops open.

      1. Leave at a quarter to eight.
      2. Sit on the left, the river is on that side.
      3. Walk the last part along the quay. It takes about ten minutes.

      > The 9:40 is cheaper, but with the change it costs you an hour.

      I can keep an eye on the price until Thursday and tell you when it moves. If you like, I also look for a table \
      near the harbour, somewhere quiet with a view of the boats.
      """

    func answer(_ daemon: FakeDaemon, _ message: MessageRecord, _ run: RunId) async {
      let thread = message.threadId
      let words = message.blocks.compactMap { block -> String? in
        if case .text(let text) = block { text.text } else { nil }
      }
      .joined(separator: " ")
      if words.lowercased() == "stop" {
        await daemon.stopRuns(in: thread)
        return
      }
      if let place = await daemon.thread(of: run), place != thread {
        // Beside the work of the talk. "Slowly" leaves time to look at it.
        try? await Task.sleep(for: words.contains("slowly") ? .seconds(600) : pace * 20)
        if !Task.isCancelled { await daemon.answer(message, run, "Yes, there is still time.") }
        return
      }
      await daemon.run(run, .running, in: thread)
      if words == "wait" { return }
      if let cuts = Self.number(after: "cut ", in: words) {
        await cut(daemon, times: cuts, seed: Self.number(after: "seed ", in: words) ?? 1)
      }
      if let trouble = Self.troubles[words] {
        await trouble(daemon)
        return
      }
      if words == "think" {
        await daemon.append(
          .stepProgress(
            StepProgress(runId: run, tool: "web_search", summary: "Looking up trains for Friday")),
          in: thread)
        try? await Task.sleep(for: pace * 30)
      }
      let text = words.contains("train") || words == "think" ? Self.long : "Noted: \(words)"
      await stream(text, daemon, thread, run)
    }

    private func stream(
      _ text: String, _ daemon: FakeDaemon, _ thread: ThreadId, _ run: RunId
    ) async {
      let id = await daemon.id("msg")
      var rest = Substring(text)
      while !rest.isEmpty, !Task.isCancelled {
        let from = text.utf16.count - rest.utf16.count
        let piece = rest.prefix(17)
        rest = rest.dropFirst(17)
        await daemon.say(
          LiveFrame(
            threadId: thread,
            payload: .messageDelta(
              MessageDelta(
                messageId: id, blockIndex: 0, text: String(piece), cleanFrom: from)))
        )
        try? await Task.sleep(for: pace)
      }
      // A stopped run keeps what was written.
      let written = String(text.dropLast(rest.count))
      await daemon.add(
        message: MessageRecord(
          id: id, threadId: thread, role: .bot, source: .bot,
          blocks: [.text(TextBlock(text: written))], runId: run, origin: .agent,
          createdAt: SampleTime.now().timeIntervalSince1970.millis))
      if !Task.isCancelled { await daemon.run(run, .succeeded, in: thread) }
    }

    /// Ends a live stream at a moment that nobody chose. At times an answer gets lost with it, or the Mac is too busy
    /// for the next connection.
    private func cut(_ daemon: FakeDaemon, times: Int, seed: Int) async {
      var chance = Chance(seed: UInt64(seed))
      for _ in 0..<times {
        while await !daemon.isWatched, !Task.isCancelled {
          try? await Task.sleep(for: .milliseconds(1))
        }
        try? await Task.sleep(for: pace * Double.random(in: 0...3, using: &chance))
        let trouble = Int.random(in: 0..<4, using: &chance)
        await daemon.turn {
          if trouble == 0 { $0.loseAnswers = 1 }
          if trouble == 1 { $0.busyFor = 1 }
        }
        await daemon.cut()
      }
    }

    private static func number(after lead: String, in words: String) -> Int? {
      guard let range = words.range(of: lead) else { return nil }
      return Int(words[range.upperBound...].prefix(while: \.isNumber))
    }
  }

  /// SplitMix64: the same seed gives the same cuts.
  private struct Chance: RandomNumberGenerator {
    var seed: UInt64

    mutating func next() -> UInt64 {
      seed &+= 0x9E37_79B9_7F4A_7C15
      var mixed = seed
      mixed = (mixed ^ (mixed >> 30)) &* 0xBF58_476D_1CE4_E5B9
      mixed = (mixed ^ (mixed >> 27)) &* 0x94D0_49BB_1331_11EB
      return mixed ^ (mixed >> 31)
    }
  }

  extension TimeInterval {
    fileprivate var millis: Int { Int(self * 1000) }
  }
#endif

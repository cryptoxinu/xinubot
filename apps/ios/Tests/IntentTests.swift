#if SURFACES
  import Foundation
  import Testing
  import XinuDemo
  import XinuProtocol
  import XinuStore

  @testable import XinuPhone
  @testable import XinuSync

  /// What Siri says aloud, also to whoever stands beside the owner.
  @Suite struct IntentTests {
    private let secret = "The code for the door is 4711."

    @Test func anAnswerIsReadWithoutTheSignsOfMarkdown() {
      let text = "# Trains\nAt **nine**.\n- Platform 4"
      let reply = AskReply(.said(text, in: "thr_1"), isUnlocked: true)
      #expect(reply.words == "Trains\nAt nine.\nPlatform 4")
      #expect(reply.answer == reply.words)
      #expect(reply.link == nil)
    }

    @Test func noPrivateWordWhileThePhoneIsLocked() {
      let reply = AskReply(.said(secret, in: "thr_1"), isUnlocked: false)
      #expect(!reply.words.contains("4711"))
      #expect(reply.answer == nil)
    }

    @Test func aLongAnswerIsCutAloudAndWholeForTheNextStep() {
      let long = String(repeating: "word ", count: 400) + "end"
      let reply = AskReply(.said(long, in: "thr_1"), isUnlocked: true)
      #expect(reply.words.count < AskReply.longest + 40)
      #expect(reply.words.hasSuffix("The rest is in Xinu Bot."))
      #expect(reply.answer == long)
    }

    /// Only this one opens the app, and what waits there is not told here.
    @Test func whatNeedsTheOwnerOpensItsCard() {
      let card = AppLink.card("crd_1", in: "thr_1")
      #expect(AskReply(.needsOwner(card), isUnlocked: true).link == card)
      let others: [Asked] = [
        .going("thr_1"), .waits("thr_1"), .ended("thr_1"), .refused("thr_1"), .noTalk, .noBot,
        .unpaired,
      ]
      for asked in others {
        let reply = AskReply(asked, isUnlocked: true)
        #expect(reply.link == nil)
        #expect(reply.answer == nil, "a sentence of the app is no answer of the bot")
        #expect(!reply.words.isEmpty)
      }
    }

    /// A page that an earlier step of a shortcut read can say anything. In the field it is marked as text from elsewhere.
    @MainActor @Test func whatAShortcutHandsOverIsQuotedInTheField() async throws {
      let demo = try await Demo(pace: .milliseconds(1))
      await demo.client.start()
      await demo.client.unlock()
      guard case .open(let workspace) = demo.client.phase else {
        Issue.record("The paired phone did not open")
        return
      }
      for _ in 0..<1000 where await demo.client.bots().isEmpty {
        try await Task.sleep(for: .milliseconds(5))
      }
      let desk = IntentDesk(client: demo.client, isUnlocked: { true })
      #expect(await desk.write("What is this?", quoted: secret, to: nil))
      guard case .thread(let thread)? = demo.client.destination else {
        Issue.record("The app does not go to the talk")
        return
      }
      let field = try await workspace.store.composer(thread).text
      #expect(field.text.hasSuffix("What is this?\n" + secret))
      let marked = try #require(field.ranges.last)
      #expect(marked.kind == .quoted && marked.end == field.text.utf16.count)
      #expect(marked.end - marked.start == secret.utf16.count)
      #expect(try await workspace.store.outbox().isEmpty, "only a tap sends it")
    }

    @Test func wordsThatWereHandedOverOpenTheirTalk() {
      let reply = AskReply(.toSend("thr_1"), isUnlocked: true)
      #expect(reply.link == .thread("thr_1") && reply.answer == nil)
      #expect(reply.words.contains("not sent yet"))
    }

    @Test func theIntentsAskForAnUnlockedPhone() {
      #expect(AskBotIntent.authenticationPolicy == .requiresLocalDeviceAuthentication)
      #expect(WriteToBotIntent.authenticationPolicy == .requiresLocalDeviceAuthentication)
    }
  }
#endif

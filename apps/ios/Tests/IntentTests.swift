import Foundation
import Testing
import XinuProtocol
import XinuSync

@testable import XinuPhone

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

  /// Words that a step of a shortcut may have put there wait for the owner's tap, and the app opens where they stand.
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

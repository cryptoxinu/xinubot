import Foundation
import Testing
import XinuProtocol
import XinuShared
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

  @Test func theIntentsAskForAnUnlockedPhone() {
    #expect(AskBotIntent.authenticationPolicy == .requiresLocalDeviceAuthentication)
    #expect(WriteToBotIntent.authenticationPolicy == .requiresLocalDeviceAuthentication)
  }

  // MARK: At home

  /// A lamp and a scene act on a locked phone, and all of it is done in the app: the widgets have no key.
  @Test func theIntentsOfTheHouseRunInTheAppAndADoorAsksForAnUnlockedPhone() {
    #expect(SetPartIntent.authenticationPolicy == .alwaysAllowed)
    #expect(LockPartIntent.authenticationPolicy == .requiresAuthentication)
    #expect(RunSceneIntent.authenticationPolicy == .alwaysAllowed)
    #expect(SetPartIntent.allowedExecutionTargets == .main)
    #expect(LockPartIntent.allowedExecutionTargets == .main)
    #expect(RunSceneIntent.allowedExecutionTargets == .main)
  }

  @Test func onlyWhatAThingHasSaidIsCalledDone() {
    let house = ShownHouse(
      parts: [
        .init(id: "a", name: "Big lamp", symbol: "lightbulb", act: .switches),
        .init(id: "b", name: "Front door", symbol: "lock", act: .locks),
      ], scenes: [.init(id: "c", name: "Evening")])
    func said(_ end: OutsideEnd, _ ask: HouseAsk) -> HouseSaid {
      HouseSaid(end, of: ask, in: house)
    }
    #expect(said(.done, .power("a", on: false)).words == "Big lamp is off.")
    #expect(said(.done, .lock("b")).words == "Front door is locked.")
    #expect(said(.done, .scene("c")).words == "Evening is set.")
    #expect(said(.underWay, .lock("b")).words == "Front door was asked to lock.")
    #expect(said(.noWay, .lock("b")).words == "No way to the server.")
    #expect(said(.noWord, .lock("b")).words == "Not known whether it was done.")
    #expect(said(.silent(["Big lamp"]), .scene("c")).words == "Big lamp did not answer.")
    #expect(said(.needsApp, .power("a", on: true)).end == .needsApp)
    #expect(HouseAsk.lock("b").part == "b" && HouseAsk.scene("c").part == nil)
    let ends: [OutsideEnd] = [
      .silent(["Big lamp"]), .isGone, .noWay, .noWord, .refused(nil), .unpaired,
    ]
    for end in ends { #expect(said(end, .scene("c")).end == .failed) }
  }
}

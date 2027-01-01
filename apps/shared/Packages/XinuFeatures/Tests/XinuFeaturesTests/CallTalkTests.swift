import Foundation
import Testing
import XinuDemo
import XinuProtocol
import XinuSpeech
import XinuSpeechTesting
import XinuSync

@testable import XinuCards
@testable import XinuFeatures

/// A call in front of the owner: its text without a gap or a doubled line, and their own place on the line (R-697).
@MainActor @Suite struct CallTalkTests {
  nonisolated private static let id = Samples.callId
  private let samples = Samples()
  private let sound = FakeCallSound()

  private struct Scene {
    let demo: Demo
    let workspace: Workspace
    let talk: CallTalk
    let card: CardId

    /// The page is open and the call goes on.
    @MainActor func live() async throws {
      talk.begin()
      try await eventually("the call is there") { talk.isLive }
    }
    @MainActor func speaks() async throws {
      await talk.takeOver()
      try await eventually("the owner speaks") { talk.sound == .speaks }
    }
    @MainActor func heard() async -> [CallSoundAsk] { await demo.daemon.phone.heard }
    @MainActor func takes() async -> Int {
      await heard().count { if case .take = $0 { true } else { false } }
    }
  }

  private func scene(
    _ body: CardRecord.Body? = nil, audio: FakeAudio = FakeAudio(),
    held: Duration = .milliseconds(2400), patience: Duration = .seconds(60),
    session: TestSession = TestSession()
  ) async throws -> Scene {
    let (demo, workspace) = try await open(.empty, session: session)
    let card = samples.card(body ?? samples.callOn())
    await demo.daemon.add(card: card)
    await demo.daemon.turn {
      $0.phone.texts[Self.id] = CallText(
        callId: Self.id, rev: 0, lines: [], isKept: false, isOver: false)
    }
    try await eventually("the card is here") { try await workspace.store.card(card.id) != nil }
    let gear = CallGear(sound: sound, audio: audio, microphone: audio, openSettings: {})
    return Scene(
      demo: demo, workspace: workspace,
      talk: CallTalk(Self.id, host: workspace, gear: gear, held: held, patience: patience),
      card: card.id)
  }

  private func line(
    _ n: Int, _ text: String, _ who: CallLine.Who = .them, _ state: CallLine.State = .said,
    at: Int? = nil
  ) -> CallLine {
    CallLine(n: n, rev: 0, who: who, text: text, state: state, at: at ?? n * 1000)
  }

  // MARK: The text

  @Test func whatIsSaidStandsThereOnceAndInItsOrder() async throws {
    let scene = try await scene()
    let daemon = scene.demo.daemon
    await daemon.says(line(1, "Good evening"), in: Self.id, isLost: true)
    try await scene.live()
    try await eventually("what was said before") {
      scene.talk.lines.map(\.text) == ["Good evening"]
    }
    await daemon.says(line(2, "Seven is", .them, .hearing), in: Self.id)
    try await eventually("still being heard") { scene.talk.lines.last?.state == .hearing }
    await daemon.says(line(2, "Seven is full", .them, .said), in: Self.id)
    // The words of a sentence can come after the answer to it.
    await daemon.says(line(3, "Then half past", .bot, at: 1500), in: Self.id)
    try await eventually("each once") {
      scene.talk.lines.map(\.text) == ["Good evening", "Then half past", "Seven is full"]
    }
  }

  /// The stream lost two lines. The next one says so, and they are read.
  @Test func aLineThatDidNotComeIsRead() async throws {
    let scene = try await scene()
    let daemon = scene.demo.daemon
    try await scene.live()
    await daemon.says(line(1, "one"), in: Self.id)
    try await eventually("the first") { scene.talk.lines.count == 1 }
    await daemon.says(line(2, "two"), in: Self.id, isLost: true)
    await daemon.says(line(3, "three"), in: Self.id, isLost: true)
    await daemon.says(line(4, "four"), in: Self.id)
    try await eventually("no gap") { scene.talk.lines.map(\.n) == [1, 2, 3, 4] }
  }

  @Test func theTextOfACallThatIsOverStaysOnNoDevice() async throws {
    let scene = try await scene()
    try await scene.live()
    await scene.demo.daemon.says(line(1, "Goodbye"), in: Self.id, over: true)
    try await eventually("it is over") { scene.talk.isOver && !scene.talk.lines.isEmpty }
    scene.talk.leave()
    #expect(scene.talk.lines.isEmpty)
  }

  /// It was not kept, so nobody can read it afterwards. The last word of the Mac has all of it.
  @Test func theLastTextIsWholeForWhoeverMissedALine() async throws {
    let scene = try await scene()
    let daemon = scene.demo.daemon
    try await scene.live()
    await daemon.says(line(1, "one"), in: Self.id)
    try await eventually("the first") { scene.talk.lines.count == 1 }
    await daemon.says(line(1, "won", .them, .said), in: Self.id, isLost: true)
    await daemon.says(line(2, "two"), in: Self.id, isLost: true)
    await daemon.says(line(3, "thr", .them, .cut), in: Self.id, over: true)
    try await eventually("whole") { scene.talk.lines.map(\.text) == ["won", "two", "thr"] }
    #expect(scene.talk.isOver && scene.talk.lines.last?.state == .cut)
  }

  /// This device was away at the end. What it had may have been said otherwise, and nobody can tell it now.
  @Test func aTextWhoseEndWasMissedIsNotShownAsIfItWereWhole() async throws {
    let scene = try await scene()
    let daemon = scene.demo.daemon
    try await scene.live()
    await daemon.says(line(1, "Seven is", .them, .hearing), in: Self.id)
    try await eventually("the first") { scene.talk.lines.count == 1 }
    await daemon.says(line(1, "Seven is full"), in: Self.id, over: true, isLost: true)
    let over = samples.callThatWent
    await daemon.update(scene.card) { $0.body = over }
    try await eventually("over") { scene.talk.isOver }
    #expect(scene.talk.lines.allSatisfy { $0.state != .hearing }, "nobody hears it any more")
    try await eventually("gone") { scene.talk.lines.isEmpty }
  }

  // MARK: What the owner asks for

  @Test func aTelephoneThatIsNotAnsweredIsSaidSoAndRingsAgain() async throws {
    let scene = try await scene()
    let talk = scene.talk
    try await scene.live()
    for _ in 1...2 {
      #expect(await talk.tell(.take(CallTake()), as: .ring))
      try await eventually("it rings") {
        talk.stand(isLinked: true)?.speaker == .phoneRings && talk.asking == nil
      }
      let nobody = samples.callOn()
      await scene.demo.daemon.update(scene.card) { $0.body = nobody }
      try await eventually("said so") { talk.problem?.contains("not answered") == true }
      #expect(talk.stand(isLinked: true)?.speaker == .bot)
      talk.problem = nil
    }
    #expect(await scene.demo.daemon.phone.asked.count == 2)
  }

  @Test func whatTheMacDoesNotTakeIsNotCalledDone() async throws {
    let scene = try await scene()
    try await scene.live()
    await scene.demo.daemon.turn {
      $0.refusals["/cards/"] = ErrorBody(
        code: .conflict, message: "there is no call now", retryable: false)
    }
    for (answer, act) in [
      (CallAnswer.take(CallTake()), CallAct.ring),
      (.whisper(CallWhisper(text: "outside is fine")), .whisper("outside is fine")),
      (.hangUp(CallHangUp()), .hangUp),
    ] {
      scene.talk.problem = nil
      #expect(await !scene.talk.tell(answer, as: act))
      #expect(scene.talk.problem != nil && scene.talk.asking == nil)
    }
    await scene.demo.daemon.turn { $0.refusals = [:] }
    #expect(await scene.talk.tell(.whisper(CallWhisper(text: "yes")), as: .whisper("yes")))
    #expect(await scene.demo.daemon.phone.asked.count == 1)
  }

  /// The Mac has taken it, and nothing has come of it yet.
  @Test func whatIsAskedForStandsThereUntilItIsDone() async throws {
    let scene = try await scene(patience: .milliseconds(300))
    let talk = scene.talk
    try await scene.live()
    await scene.demo.daemon.turn { $0.phone.isSlow = true }
    #expect(await talk.tell(.take(CallTake()), as: .ring))
    #expect(talk.stand(isLinked: true)?.asking == .ring && talk.problem == nil)
    #expect(await !talk.tell(.take(CallTake()), as: .ring), "asked for once")
    try await eventually("said so") { talk.asking == nil && talk.problem != nil }
  }

  // MARK: Taking over

  /// The line answers nothing. The owner does not wait before it for ever, and the bot speaks on.
  @Test func aLineThatLetsNobodyInIsSaidSo() async throws {
    let scene = try await scene(patience: .milliseconds(300))
    try await scene.live()
    scene.talk.listen()
    try await eventually("it hears") { scene.talk.sound == .hears }
    await scene.demo.daemon.turn { $0.phone.isSlow = true }
    await scene.talk.takeOver()
    #expect(scene.talk.sound == .taking)
    try await eventually("said so") { scene.talk.problem != nil }
    try await eventually("the microphone is off") { sound.state == .hears }
    #expect(scene.talk.sound == .hears)
    await scene.demo.daemon.turn { $0.phone.isSlow = false }
    scene.talk.problem = nil
    try await scene.speaks()
  }

  @Test func theOwnerTakesOverTwiceAndTheBotGoesOnInBetween() async throws {
    let scene = try await scene()
    let talk = scene.talk
    try await scene.live()
    await scene.demo.daemon.says(line(1, "I would like", .bot, .hearing), in: Self.id)
    for round in 1...2 {
      try await scene.speaks()
      #expect(sound.state == .speaks)
      sound.says("hello \(round)")
      try await eventually("they are heard") {
        await scene.heard().contains {
          if case .sound(let said) = $0 {
            Data(base64Encoded: said.data) == Data("hello \(round)".utf8)
          } else {
            false
          }
        }
      }
      talk.handBack()
      try await eventually("the bot speaks") { await !scene.demo.daemon.phone.speaks }
      try await eventually("the microphone is off") { sound.state == .hears }
      #expect(talk.sound == .hears && talk.problem == nil)
    }
    #expect(await scene.takes() == 2)
  }

  /// Nothing is said before the line has let them in.
  @Test func theMicrophoneIsOpenBeforeTheLineIsAsked() async throws {
    let scene = try await scene()
    try await scene.live()
    try await scene.speaks()
    sound.says("first word")
    try await eventually("heard") { await scene.heard().count >= 2 }
    guard case .take = await scene.heard().first else {
      return #expect(Bool(false), "something came before they asked for the line")
    }
  }

  @Test func whoeverOnlyListensOpensNoMicrophone() async throws {
    let audio = FakeAudio(permission: .denied, allows: false)
    let scene = try await scene(audio: audio)
    try await scene.live()
    scene.talk.listen()
    try await eventually("it hears") { scene.talk.sound == .hears }
    await scene.demo.daemon.sounds(Data("music".utf8))
    try await eventually("played") { sound.played == [Data("music".utf8)] }
    #expect(sound.state == .hears)
    #expect(await scene.heard().isEmpty)
    scene.talk.silence()
    try await eventually("silent") { sound.state == .off }
  }

  @Test func withoutTheMicrophoneTheBotGoesOn() async throws {
    let scene = try await scene(audio: FakeAudio(permission: .denied, allows: false))
    try await scene.live()
    await scene.talk.takeOver()
    #expect(scene.talk.isRefused && !scene.talk.sound.isOn)
    #expect(await scene.takes() == 0)
  }

  @Test func aMicrophoneThatDoesNotOpenIsSaidSo() async throws {
    let scene = try await scene()
    try await scene.live()
    sound.failsToSpeak()
    await scene.talk.takeOver()
    #expect(scene.talk.problem != nil && scene.talk.sound != .speaks)
    #expect(await scene.takes() == 0)
  }

  /// Another call took the microphone. Whoever is on the line waits for nobody.
  @Test func whenTheMicrophoneGoesTheBotGoesOn() async throws {
    let audio = FakeAudio()
    let scene = try await scene(audio: audio)
    try await scene.live()
    try await scene.speaks()
    audio.happens(.interrupted)
    try await eventually("handed back") { await !scene.demo.daemon.phone.speaks }
    #expect(scene.talk.problem != nil && scene.talk.sound == .hears)
  }

  @Test func aLineThatIsRefusedLeavesTheBotSpeaking() async throws {
    let scene = try await scene()
    try await scene.live()
    await scene.demo.daemon.turn { $0.phone.refuses = "You speak on another device already." }
    await scene.talk.takeOver()
    try await eventually("refused") { scene.talk.problem == "You speak on another device already." }
    try await eventually("it listens") { scene.talk.sound == .hears && sound.state == .hears }
  }

  // MARK: A lost connection

  @Test func aShortLossPutsTheOwnerBackOnTheLine() async throws {
    let scene = try await scene(held: .seconds(60))
    try await scene.live()
    try await scene.speaks()
    await scene.demo.daemon.cutSound()
    try await eventually("asked again") { await scene.takes() == 2 }
    try await eventually("they speak") { scene.talk.sound == .speaks }
    #expect(scene.talk.problem == nil && sound.state == .speaks)
  }

  /// The bot has gone on meanwhile. Nobody is put on the line without knowing it.
  @Test func afterALongLossTheOwnerTakesOverAnew() async throws {
    let scene = try await scene(held: .zero)
    try await scene.live()
    try await scene.speaks()
    await scene.demo.daemon.cutSound()
    try await eventually("said so") { scene.talk.problem != nil }
    try await eventually("it listens again") { scene.talk.sound == .hears }
    #expect(await scene.takes() == 1)
    try await scene.speaks()
    #expect(await scene.takes() == 2)
  }

  // MARK: Pages and the end

  @Test func theOwnerSpeaksOnWhileTheyLookAtAnotherPage() async throws {
    let scene = try await scene()
    try await scene.live()
    try await scene.speaks()
    scene.talk.leave()
    #expect(scene.talk.sound == .speaks)
    sound.says("still here")
    try await eventually("heard") { await scene.heard().count >= 2 }
    scene.talk.begin()
    scene.talk.handBack()
    scene.talk.leave()
    #expect(!scene.talk.sound.isOn, "nobody listens to a call that they do not look at")
  }

  /// From the cover of a locked app. Without the Mac they are at least off the line, and the microphone is closed.
  @Test(arguments: [true, false]) func theCoverOfALockedAppHangsUp(isTaken: Bool) async throws {
    let scene = try await scene()
    try await scene.live()
    try await scene.speaks()
    if !isTaken {
      await scene.demo.daemon.turn {
        $0.refusals["/cards/"] = ErrorBody(
          code: .conflict, message: "there is no call now", retryable: false)
      }
    }
    let hangsUp = try #require(scene.workspace.hangsUp)
    await hangsUp()
    #expect(!scene.talk.sound.isOn && !scene.workspace.isOnTheLine)
    #expect(await scene.demo.daemon.phone.asked.count == (isTaken ? 1 : 0))
    try await eventually("the microphone is off") { sound.state == .off }
  }

  /// The whole way from the cover. The Mac hears that they hang up, and nothing is read or sent beside it: nobody has proved
  /// that they are the owner.
  @Test func aLockedAppHangsUpWithoutItsSync() async throws {
    let session = TestSession()
    let scene = try await scene(session: session)
    try await scene.live()
    try await scene.speaks()
    let (daemon, client) = (scene.demo.daemon, scene.demo.client)
    session.set(opens: false)
    session.send(.locked)
    try await eventually("covered") { client.isHeld && !scene.workspace.link.isLive }
    let before = await daemon.seen.count
    await client.endHeldCall()
    #expect(await daemon.phone.asked == [.hangUp(CallHangUp())])
    #expect(await daemon.seen.dropFirst(before).map(\.path) == ["/cards/\(scene.card)/answer"])
    #expect(!scene.talk.sound.isOn && !scene.workspace.isOnTheLine && !scene.workspace.link.isLive)
    try await eventually("locked") {
      if case .locked = client.phase { true } else { false }
    }
  }

  @Test func theEndOfTheCallClosesTheMicrophone() async throws {
    let scene = try await scene()
    try await scene.live()
    try await scene.speaks()
    let over = samples.callThatWent
    await scene.demo.daemon.update(scene.card) { $0.body = over }
    try await eventually("silent") { !scene.talk.sound.isOn && sound.state == .off }
    #expect(scene.talk.isOver && !scene.talk.isLive)
  }

  // MARK: What the page shows

  @Test func thePageSaysWhoSpeaks() async throws {
    let scene = try await scene()
    try await scene.live()
    #expect(scene.talk.stand(isLinked: true)?.speaker == .bot)
    let owner: [(CallLive.Owner, CallLive.By?, CallStand.Speaker)] = [
      (.called, .phone, .phoneRings), (.on, .phone, .onPhone), (.on, .app, .elsewhere),
    ]
    for (state, by, speaker) in owner {
      let body = samples.callOn { ($0.owner, $0.by) = (state, by) }
      await scene.demo.daemon.update(scene.card) { $0.body = body }
      try await eventually("\(speaker)") { scene.talk.stand(isLinked: true)?.speaker == speaker }
    }
    try await scene.speaks()
    #expect(scene.talk.stand(isLinked: true)?.speaker == .here)
  }

  @Test func aWishFromTheLockScreenHoldsOnceAndNotForLong() {
    let command = CallCommand()
    let now = Date()
    command.takeOver(Self.id, at: now)
    #expect(!command.take("act_other", at: now))
    #expect(command.take(Self.id, at: now) && !command.take(Self.id, at: now))
    command.takeOver(Self.id, at: now)
    #expect(!command.take(Self.id, at: now.addingTimeInterval(60)))
  }

  // MARK: The page of the calls

  @Test func aLineAndAnsweringAreOfferedAsTheyWereWritten() async throws {
    let (demo, workspace) = try await open(.empty)
    await demo.daemon.turn { $0.phone.view = Samples.callsView() }
    let model = CallsModel(workspace, zone: "Europe/Lisbon")
    await model.read()
    (model.line, model.lineMonth) = ("+13125550110", 50)
    guard case .phoneLine(let line)? = await model.lineSheet() else {
      return #expect(Bool(false), "\(model.problem ?? "no sheet")")
    }
    #expect(line.sheet.number == "+13125550110" && line.sheet.monthMicro == 50_000_000)
    #expect(line.sheet.rules == FakeDaemon.phoneRules)
    await demo.daemon.turn { $0.phone.view = Samples.callsOn }
    await model.read()
    (model.calendar, model.from, model.to, model.mayMove) = ("acc_calendar", 8, 12, true)
    guard case .answering(let answers)? = await model.answeringSheet() else {
      return #expect(Bool(false), "\(model.problem ?? "no sheet")")
    }
    let times = try #require(answers.sheet.appointments)
    #expect(times.open == [CallOpenTime(days: [1, 2, 3, 4, 5], from: "08:00", to: "12:00")])
    #expect(times.zone == "Europe/Lisbon" && times.mayMove && times.minutes == 30)
    #expect(answers.sheet.mostSeconds == 300)
  }

  @Test func eachChoiceIsMadeAloneAndTheCodeProvesTheNumber() async throws {
    let (demo, workspace) = try await open(.empty)
    await demo.daemon.turn {
      $0.phone.view = Samples.callsView {
        ($0.canCall, $0.line) = (true, PhoneLineView(sheet: Samples.phoneLine, state: .on))
      }
    }
    let model = CallsModel(workspace)
    await model.read()
    await model.choose(opening: .saysIt)
    await model.choose(keepText: true)
    await model.choose(takes: .phone)
    #expect(model.view?.opening == .saysIt && model.view?.keepsText == true)
    #expect(model.view?.takes == .phone && model.view?.voice == .gemini)
    (model.name, model.number) = ("Mara Quill", "+13125550199")
    await model.sendCode()
    #expect(model.view?.asked == "+13125550199" && model.view?.number == nil)
    model.code = FakeDaemon.phoneCode
    await model.checkCode()
    #expect(model.view?.number == "+13125550199" && model.code.isEmpty && model.problem == nil)
  }
}

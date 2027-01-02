import DaemonHost
import Foundation
import HelperCore
import MacCore
import Testing
import XinuProtocol

@testable import XinuHost

/// The daemon, the phone and the program that makes the Mac, as the page sees them.
@MainActor private final class Around {
  var seen = MacSeen(
    state: .notConfigured, ok: false, checks: [.init(name: .licence, ok: false)], proposes: 4096,
    terms: "Apple’s sentence",
    sizes: [.init(memoryMb: 8192, holdsMb: 8704), .init(memoryMb: 4096, holdsMb: 4608)],
    asked: false)
  var space: String?
  var isConfirmed = true
  var isAway = false
  var failsToPrepare = false
  var answer = MacAsked.State.asked
  var end = MakingEnd.made(os: "27.0.0")
  var progress: MakingView?
  var done: [String] = []
  /// Is called while it is made.
  var within: @MainActor () async -> Void = {}
  var whileLooking: @MainActor () async -> Void = {}
  var whileConfirming: @MainActor () -> Void = {}

  func model() -> OwnMacModel {
    OwnMacModel(
      .init(
        look: { [self] choice, isThere in
          if isAway { throw HelperFailure(.toolFailed, "Xinu Bot is not running") }
          done.append("look \(choice.space) \(isThere)")
          await whileLooking()
          return seen
        },
        ask: { [self] space, memoryMb in
          done.append("ask \(space) \(memoryMb.map(String.init) ?? "-")")
          return answer
        },
        reserve: { [self] choice in
          done.append("reserve \(choice.space) \(choice.memoryMb.map(String.init) ?? "-")")
          return KeptPlace(attempt: 9, daemon: 1)
        },
        start: { [self] in done.append("start \($0)") },
        shutDown: { [self] in done.append("shut down") },
        changed: { [self] in done.append("changed") },
        confirm: { [self] question in
          done.append("confirm \(question)")
          whileConfirming()
          return isConfirmed
        },
        space: { [self] in space }, image: { [self] in done.append("image") },
        make: { [self] space, kept in
          done.append("make \(space) \(kept.attempt)")
          await within()
          if failsToPrepare { throw HelperFailure(.toolFailed, "kit failed") }
          if case .made = end { self.space = space }
          return end
        },
        making: { [self] in progress }, stopMaking: { [self] in done.append("stop") },
        reset: { [self] copy in done.append("reset \(copy.rawValue)") },
        delete: { [self] in space = nil }))
  }
  /// What was done but looked at.
  var acts: [String] { done.filter { !$0.hasPrefix("look") } }
}

@Suite("page.own_mac", .timeLimit(.minutes(1))) @MainActor struct OwnMacModelTests {
  private let around = Around()

  @Test("the size that fits for good is chosen already, and the phone signs what is on the page")
  func signs() async {
    let model = around.model()
    await model.look()
    #expect(model.memoryMb == 4096 && !model.isSigned && !model.mayMake)
    model.space = "work"
    model.memoryMb = nil
    await model.look()
    #expect(model.memoryMb == nil, "what the owner chose stays")
    await model.ask()
    #expect(around.acts == ["ask work -"] && model.trouble == nil)
    around.seen.checks = [.init(name: .licence, ok: true), .init(name: .enabled, ok: false)]
    await model.look()
    #expect(!model.isSigned, "Apple's sentence alone switches nothing on")
    around.seen.checks = [.init(name: .licence, ok: true), .init(name: .enabled, ok: true)]
    around.seen.ok = true
    await model.look()
    #expect(model.isSigned && model.mayMake)
    model.memoryMb = 8192
    #expect(!model.isSigned && !model.mayMake, "another size is another signature")
    model.memoryMb = nil
    #expect(model.isSigned && model.mayMake)
    model.space = "personal"
    #expect(!model.isSigned && !model.mayMake, "nobody has looked at that space yet")
    // The page changes while the daemon still looks at the choice before.
    around.whileLooking = { model.memoryMb = 4096 }
    await model.look()
    #expect(!model.mayMake)
    around.whileLooking = {}
    await model.look()
    #expect(model.mayMake)
    around.answer = .declined
    await model.ask()
    #expect(model.trouble?.contains("no") == true)
  }

  @Test("it is made after the owner has shown who they are, in the place that the daemon kept")
  func makes() async {
    let model = around.model()
    around.seen.ok = true
    await model.look()
    around.isConfirmed = false
    await model.make()
    #expect(around.acts == ["confirm makeMac"])
    around.done = []
    around.isConfirmed = true
    // What was on the page when it was pressed is made.
    around.whileConfirming = { model.space = "work" }
    around.within = { [around] in
      #expect(model.progress?.step == .image && !model.mayMake)
      around.progress = MakingView(step: .install, percent: 5)
      await model.look()
      #expect(model.progress?.percent == 5)
      around.progress = nil
      await model.look()
      #expect(model.progress != nil, "its last moments")
      // A second press is none.
      await model.make()
    }
    await model.make()
    #expect(
      around.acts == ["confirm makeMac", "reserve personal 4096", "make personal 9", "changed"])
    #expect(model.progress == nil && model.there == "personal" && model.trouble == nil)
    #expect(around.done.last == "look personal true")
  }

  @Test func thrownPreparationReleasesPlace() async {
    let model = around.model()
    around.failsToPrepare = true
    await model.make()
    #expect(around.acts.last == "changed")
    #expect(model.trouble == "Kit failed." && model.progress == nil && !model.isBusy)
  }

  @Test(arguments: MakingFault.allCases)
  func everyFaultHasItsSentence(_ fault: MakingFault) async {
    let model = around.model()
    around.end = .not(fault)
    await model.make()
    #expect(model.trouble == OwnMacModel.words(fault) && model.there == nil)
    #expect(around.acts.last == "changed", "the daemon gives the place back")
  }

  @Test("set back and deleted only after the same question, and the daemon looks anew")
  func changes() async {
    let model = around.model()
    around.space = "personal"
    await model.look()
    around.isConfirmed = false
    await model.reset()
    await model.delete()
    #expect(around.acts == ["confirm resetMac", "confirm deleteMac"] && model.there != nil)
    around.done = []
    around.isConfirmed = true
    await model.reset()
    await model.reset(to: .beforeRun)
    await model.delete()
    #expect(
      around.acts == [
        "confirm resetMac", "reset setup", "changed", "confirm rewindMac", "reset before_run",
        "changed", "confirm deleteMac", "changed",
      ])
    #expect(model.there == nil)
  }

  @Test("what can be done with it fits how it is, and one that rests can be woken")
  func acts() async {
    let model = around.model()
    around.seen.state = .off
    around.seen.ok = true
    await model.look()
    #expect(model.acts.isEmpty, "there is none")
    around.space = "work"
    let of: [(MacSeen.State, [OwnMacModel.Act])] = [
      (.off, [.start]), (.failed, [.start]), (.starting, [.shutDown]), (.awake, [.shutDown]),
      (.resting, [.wake, .shutDown]), (.stopping, []),
    ]
    for (state, acts) in of {
      around.seen.state = state
      await model.look()
      #expect(model.acts == acts, "\(state)")
    }
    // The checks say that one is awake already, and they are about a start.
    around.seen.ok = false
    around.seen.state = .resting
    await model.look()
    #expect(model.may(.wake) && model.may(.shutDown) && !model.may(.start))
    around.done = []
    await model.act(.wake)
    await model.act(.shutDown)
    #expect(around.acts == ["start work", "shut down"])
  }

  @Test("a version that makes none says so, and starts no program that asks Apple")
  func closed() async {
    around.seen.ok = false
    around.seen.checks = [
      .init(name: .version, ok: false), .init(name: .licence, ok: true),
      .init(name: .enabled, ok: true),
    ]
    let model = around.model()
    // The first round has two looks: at nothing kept ready, and at the size that is proposed.
    let page = Task { await model.follow() }
    while around.done.count(where: { $0.hasPrefix("look") }) < 2, !Task.isCancelled {
      await Task.yield()
    }
    page.cancel()
    await page.value
    #expect(model.isClosed && !model.mayMake && around.acts.isEmpty)
    // One that can is asked about at once.
    around.seen.checks[0].ok = true
    let open = Task { await model.follow() }
    while around.acts.isEmpty, !Task.isCancelled { await Task.yield() }
    open.cancel()
    await open.value
    #expect(!model.isClosed && around.acts == ["image"])
  }

  @Test("without the daemon it says so, and forgets it when the daemon is back")
  func away() async {
    let model = around.model()
    around.isAway = true
    await model.look()
    #expect(model.trouble == "Xinu Bot is not running." && model.seen == nil && !model.mayMake)
    around.isAway = false
    await model.look()
    #expect(model.trouble == nil && model.seen != nil)
  }
}

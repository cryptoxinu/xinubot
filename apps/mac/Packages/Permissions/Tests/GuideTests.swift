import Foundation
import HelperCore
import HelperTestSupport
import Synchronization
import Testing

@testable import PermissionGuide

/// macOS and the app around the guide, in memory. It counts every question it would have shown.
final class FakeMac: Sendable {
  struct Now {
    var states: [String: PermissionState] = [:]
    var asked: [String] = []
    var opened: [String] = []
    var reads: [String] = []
    var on: Set<String> = []
    var memory = GuideMemory()
    var restarts = 0
    var comesBack = true
    var switchAnswers = true
  }
  let now = Mutex(Now())
  let clock = TestClock()
  /// What the owner answers when macOS asks.
  let answer = Mutex<PermissionState?>(.granted)

  func registry(_ rows: [PermissionRow] = PermissionRow.all) -> PermissionRegistry {
    var all = PermissionRegistry()
    for row in rows.reversed() {
      all.register(
        row,
        PermissionProbe {
          self.now.withLock { now in
            now.reads.append(row.id)
            return now.states[row.id] ?? (row.settings == nil ? .granted : .notAsked)
          }
        },
        PermissionRequest(
          ask: {
            let answer = self.answer.withLock { $0 }
            self.now.withLock { now in
              now.asked.append(row.id)
              if let answer { now.states[row.id] = answer }
            }
          }, openSettings: { self.now.withLock { $0.opened.append(row.id) } }))
    }
    return all
  }

  func parts(restart: @escaping @MainActor @Sendable () async -> Void = {}) -> GuideParts {
    GuideParts(
      load: { self.now.withLock { $0.memory } },
      save: { new in self.now.withLock { $0.memory = new } },
      isOn: { name in self.now.withLock { $0.on.contains(name) } },
      turnOn: { name in
        self.now.withLock { now in
          if now.switchAnswers { now.on.insert(name) }
          return now.switchAnswers
        }
      },
      turnOff: { name in
        self.now.withLock { now in
          if now.switchAnswers { now.on.remove(name) }
          return now.switchAnswers
        }
      }, clock: clock,
      comesBack: { self.now.withLock { $0.comesBack } },
      restart: {
        self.now.withLock { $0.restarts += 1 }
        await restart()
      })
  }

  @MainActor func guide(
    _ installed: Set<String>, restart: @escaping @MainActor @Sendable () async -> Void = {}
  ) -> GuideModel { GuideModel(registry(), installed: installed, parts(restart: restart)) }

  func set(_ id: String, _ state: PermissionState) { now.withLock { $0.states[id] = state } }
  var asked: [String] { now.withLock { $0.asked } }
  var opened: [String] { now.withLock { $0.opened } }
  var reads: [String] { now.withLock { $0.reads } }
}

extension FakeMac {
  /// The minute in which a row looks by itself.
  @MainActor func minute(_ guide: GuideModel) async {
    for _ in 1..<GuideModel.looks {
      await until { self.clock.sleepers == 1 }
      clock.advance(1)
    }
    await settled(guide)
  }
}

@MainActor private func settled(_ guide: GuideModel) async {
  while guide.lines.contains(where: { $0.act == .wait }) { await Task.yield() }
}
extension GuideModel {
  fileprivate func act(_ id: String) -> GuideLine.Act? { lines.first { $0.id == id }?.act }
}

@Suite("guide.order") struct OrderTests {
  @Test(
    arguments: [
      ([], ["notifications", "login"]),
      (["files"], ["notifications", "login", "folders"]),
      (
        ["apple.messages", Switches.texting], ["notifications", "login", "full_disk", "texting"]
      ),
      (
        ["apple.contacts", "apple.calendar"],
        ["notifications", "login", "calendars", "contacts"]
      ),
      (["desktop", "files"], ["notifications", "login", "accessibility", "screen", "folders"]),
      (
        Set(Switches.namespaces),
        [
          "notifications", "login", "accessibility", "screen", "folders", "calendars", "contacts",
          "backup", "node", "full_disk",
        ]
      ),
    ] as [(Set<String>, [String])])
  func theOrderOfTheRulingAndOnlyWhatIsNeeded(_ installed: Set<String>, _ expected: [String]) {
    #expect(FakeMac().registry().rows(installed).map(\.id) == expected)
  }

  @Test func everyNamespaceOfTheHelperHasItsRow() {
    let known = Set(PermissionRow.all.compactMap(\.namespace))
    #expect(known == Set(Switches.namespaces + [Switches.textGrants, Switches.texting]))
    #expect(PermissionRow.all.filter(\.manual).map(\.id) == ["full_disk"])
  }
}

@Suite("guide.only_the_button") @MainActor struct ButtonTests {
  @Test func openingAndLookingAskNothing() async {
    let mac = FakeMac()
    let guide = mac.guide(Set(Switches.namespaces))
    await guide.open()
    await guide.look()
    #expect(mac.asked.isEmpty && mac.opened.isEmpty && mac.now.withLock { $0.on.isEmpty })
    // Twice each of the ten rows. What is no namespace, such as texts without asking, was not installed.
    #expect(mac.reads.count == 20)
    guide.close()
    await guide.look()
    #expect(mac.reads.count == 20)
  }

  @Test func oneButtonAsksOnceAndTurnsItsSwitchOn() async {
    let mac = FakeMac()
    let guide = mac.guide(["apple.calendar", "apple.contacts"])
    await guide.open()
    #expect(guide.next == "notifications")
    await guide.press("calendars")
    await settled(guide)
    #expect(mac.asked == ["calendars"])
    #expect(mac.now.withLock { $0.on } == ["apple.calendar"])
    #expect(guide.act("calendars") == GuideLine.Act.none && guide.act("contacts") == .ask)
    await guide.press("calendars")
    #expect(mac.asked == ["calendars"])
  }

  @Test func aRowReadsOnceASecondForAMinute() async {
    let mac = FakeMac()
    mac.answer.withLock { $0 = nil }
    mac.set("full_disk", .missing)
    let guide = mac.guide(["apple.messages"])
    await guide.open()
    let before = mac.reads.count
    await guide.press("full_disk")
    #expect(mac.asked.isEmpty && mac.opened == ["full_disk"])
    await mac.minute(guide)
    #expect(mac.reads.count - before == GuideModel.looks && mac.clock.sleepers == 0)
    #expect(guide.act("full_disk") == .settings)
  }

  @Test func whatIsSetByHandIsSeenByItself() async {
    let mac = FakeMac()
    mac.set("full_disk", .missing)
    let guide = mac.guide(["apple.messages"])
    await guide.open()
    await guide.press("full_disk")
    await until { mac.clock.sleepers == 1 }
    mac.set("full_disk", .granted)
    mac.clock.advance(1)
    await settled(guide)
    #expect(guide.act("full_disk") == GuideLine.Act.none)
    #expect(mac.now.withLock { $0.on } == ["apple.messages"])
  }

  @Test func aClosedWindowReadsNothing() async {
    let mac = FakeMac()
    mac.answer.withLock { $0 = nil }
    let guide = mac.guide([])
    await guide.open()
    await guide.press("notifications")
    await until { mac.clock.sleepers == 1 }
    guide.close()
    await until { mac.clock.sleepers == 0 }
    let reads = mac.reads.count
    mac.clock.advance(120)
    #expect(mac.reads.count == reads)
  }

  @Test func takenBackWithOneTapAndMacOSIsNotAskedAgain() async {
    let mac = FakeMac()
    mac.set("contacts", .granted)
    mac.now.withLock { $0.on = ["apple.contacts"] }
    let guide = mac.guide(["apple.contacts"])
    await guide.open()
    await guide.turnOff("contacts")
    #expect(mac.now.withLock { $0.on.isEmpty } && guide.act("contacts") == .turnOn)
    // Looking does not switch it on again.
    await guide.look()
    #expect(mac.now.withLock { $0.on.isEmpty })
    await guide.press("contacts")
    #expect(mac.now.withLock { $0.on } == ["apple.contacts"] && mac.asked.isEmpty)
  }

  /// Without backups the next loss is for good, so their switch asks first (R-546). "No" leaves it on.
  @Test func aSwitchThatStaysOnIsShownAsOn() async {
    let mac = FakeMac()
    mac.set("backup", .granted)
    mac.now.withLock { now in
      now.on = ["backup"]
      now.switchAnswers = false
    }
    let guide = mac.guide(["backup"])
    await guide.open()
    await guide.turnOff("backup")
    #expect(guide.lines.last?.isOn == true && guide.act("backup") == GuideLine.Act.none)
    #expect(guide.fault == nil)
    mac.now.withLock { $0.switchAnswers = true }
    await guide.turnOff("backup")
    #expect(mac.now.withLock { $0.on.isEmpty } && guide.act("backup") == .turnOn)
  }

  @Test func twoRowsOfOneSwitchGoOnTogether() async {
    let mac = FakeMac()
    let guide = mac.guide(["desktop"])
    await guide.open()
    await guide.press("accessibility")
    await settled(guide)
    #expect(mac.now.withLock { $0.on.isEmpty })
    await guide.press("screen")
    await settled(guide)
    #expect(mac.now.withLock { $0.on } == ["desktop"] && mac.asked == ["accessibility", "screen"])
  }
}

@Suite("guide.denied") @MainActor struct DeniedTests {
  @Test func aRefusedRowOpensSettingsAndIsNotAskedAgain() async {
    let mac = FakeMac()
    mac.answer.withLock { $0 = .denied }
    let guide = mac.guide(["apple.calendar"])
    await guide.open()
    await guide.press("calendars")
    await settled(guide)
    #expect(guide.act("calendars") == .settings && mac.now.withLock { $0.on.isEmpty })
    await guide.press("calendars")
    await settled(guide)
    #expect(mac.asked == ["calendars"] && mac.opened == ["calendars"])
  }

  /// macOS does not say of these whether it asked, so the guide remembers it over a new start.
  @Test func whatMacOSDoesNotTellIsRemembered() async {
    let mac = FakeMac()
    mac.answer.withLock { $0 = .missing }
    mac.set("accessibility", .missing)
    let first = mac.guide(["desktop"])
    await first.open()
    await first.press("accessibility")
    first.close()
    let second = mac.guide(["desktop"])
    await second.open()
    await second.press("accessibility")
    second.close()
    #expect(mac.asked == ["accessibility"] && mac.opened == ["accessibility"])
  }

  /// An update may take a permission away. It was there, so it may be asked for once more.
  @Test func whatWasLostAfterItWasThereIsMissing() async {
    let mac = FakeMac()
    let guide = mac.guide(["desktop"])
    await guide.open()
    await guide.press("accessibility")
    await settled(guide)
    mac.set("accessibility", .missing)
    await guide.look()
    #expect(guide.act("accessibility") == .ask)
  }
}

@Suite("guide.old_press") @MainActor struct OldPressTests {
  private var weeks: Double { 21 * 24 * 60 * 60 }
  private func wanted(_ mac: FakeMac) -> Set<String> { mac.now.withLock { $0.memory.wanted } }
  private func isOn(_ mac: FakeMac) -> Bool { mac.now.withLock { !$0.on.isEmpty } }

  /// The question stands open and nobody answers it. The row stops waiting after its minute all the same.
  @Test func theMinuteBeginsWithThePress() async {
    let mac = FakeMac()
    let (never, answer) = AsyncStream<Void>.makeStream()
    var registry = PermissionRegistry()
    let row = PermissionRow.calendars
    registry.register(
      row, PermissionProbe { mac.now.withLock { $0.states[row.id] ?? .notAsked } },
      PermissionRequest(ask: { for await _ in never {} }, openSettings: {}))
    let guide = GuideModel(registry, installed: ["apple.calendar"], mac.parts())
    await guide.open()
    let press = Task { await guide.press(row.id) }
    while guide.act(row.id) != .wait { await Task.yield() }
    await mac.minute(guide)
    #expect(guide.act(row.id) == .ask && wanted(mac).isEmpty)
    // The answer comes much later and is only shown.
    mac.set(row.id, .granted)
    answer.finish()
    await press.value
    await guide.look()
    #expect(guide.act(row.id) == .turnOn && !isOn(mac))
  }

  @Test func aRefusalEndsIt() async {
    let mac = FakeMac()
    mac.answer.withLock { $0 = .denied }
    let guide = mac.guide(["apple.calendar"])
    await guide.open()
    await guide.press("calendars")
    await settled(guide)
    #expect(wanted(mac).isEmpty)
    // Allowed for another reason: the switch is the owner's to press.
    mac.set("calendars", .granted)
    await guide.look()
    #expect(guide.act("calendars") == .turnOn && !isOn(mac))
  }

  /// The window was closed in the middle, and is opened again: a moment later, and weeks later.
  @Test(arguments: [true, false]) func overANewStartItCountsForAMoment(_ soon: Bool) async {
    let mac = FakeMac()
    mac.answer.withLock { $0 = nil }
    let first = mac.guide(["apple.calendar"])
    await first.open()
    await first.press("calendars")
    first.close()
    #expect(wanted(mac) == ["apple.calendar"])
    mac.set("calendars", .granted)
    mac.clock.advance(soon ? 60 : weeks)
    let next = mac.guide(["apple.calendar"])
    await next.open()
    #expect(isOn(mac) == soon && wanted(mac).isEmpty)
  }
}

@Suite("guide.unknown") @MainActor struct UnknownTests {
  @Test func whatCannotBeReadCountsAsMissing() async {
    let mac = FakeMac()
    for id in ["notifications", "login"] { mac.set(id, .unknown) }
    let guide = mac.guide([])
    #expect(guide.allowed == 0)
    await guide.open()
    #expect(guide.allowed == 0 && guide.lines.map(\.isDone) == [false, false])
  }
}

@Suite("guide.restart") @MainActor struct RestartTests {
  private func asked(_ mac: FakeMac) async -> GuideModel {
    for id in ["accessibility", "screen"] { mac.set(id, .missing) }
    mac.answer.withLock { $0 = .missing }
    let guide = mac.guide(["desktop"])
    await guide.open()
    for id in ["accessibility", "screen"] {
      #expect(guide.restart == .none)
      await guide.press(id)
      await mac.minute(guide)
    }
    return guide
  }

  @Test func itIsOfferedAfterTheRowsThatNeedIt() async {
    let mac = FakeMac()
    let guide = await asked(mac)
    #expect(guide.restart == .offered && guide.next == nil)
    await guide.startAgain()
    #expect(mac.now.withLock { $0.restarts } == 1)
  }

  @Test func theNextStartSaysHowOftenAndHowLong() async {
    let mac = FakeMac()
    await asked(mac).close()
    // What the app kept when it ended.
    mac.now.withLock { now in
      now.memory.restarts = 1
      now.memory.restartedAt = mac.clock.now()
      now.states["accessibility"] = .granted
      now.states["screen"] = .granted
    }
    mac.clock.advance(4)
    #expect(mac.now.withLock { $0.memory }.isBack(mac.clock.now()))
    let next = mac.guide(["desktop"])
    await next.open()
    #expect(next.restart == .took(times: 1, seconds: 4))
    #expect(mac.now.withLock { $0.on } == ["desktop"])
    #expect(!mac.now.withLock { $0.memory }.isBack(mac.clock.now()))
  }

  @Test func withoutLaunchdTheOwnerOpensItAgain() async {
    let mac = FakeMac()
    mac.now.withLock { $0.comesBack = false }
    #expect(await asked(mac).restart == .byHand)
  }

  /// A Stop was first, or the daemon did not end: the app is still the old one, and says so.
  @Test func aNewStartThatDidNotComeIsSaidAndStillOffered() async {
    let mac = FakeMac()
    let guide = await asked(mac)
    await guide.startAgain()
    #expect(guide.restart == .failed && guide.next == nil)
    let kept = mac.now.withLock { $0.memory }
    #expect(kept.restartedAt == nil && kept.restarts == 0)
    #expect(kept.forRestart == ["accessibility", "screen"])
    await guide.look()
    #expect(guide.restart == .failed)
    await guide.startAgain()
    #expect(mac.now.withLock { $0.restarts } == 2)
  }
}

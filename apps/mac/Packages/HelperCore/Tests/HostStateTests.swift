import HelperTestSupport
import Synchronization
import Testing
import XinuProtocol

@testable import HelperCore

/// What macOS prints on a laptop. The part for the battery has other values.
private let laptop = """
  Battery Power:
   Sleep On Power Button 1
   sleep                1
   displaysleep         2
  AC Power:
   Sleep On Power Button 1
   autorestart          0
   displaysleep         10
   sleep                0 (sleep prevented by coreaudiod)

  """

@Suite("readiness.read") struct ReadinessTests {
  private func read(_ commands: FakeCommands) async -> ReadinessResult {
    await Readiness(commands: commands, lidClosed: { true }, hasDisplay: { nil }).read()
  }

  @Test func theValuesAreThoseForWhilePluggedIn() async {
    let commands = FakeCommands()
    commands.set("pmset", 0, laptop)
    #expect(
      await read(commands)
        == ReadinessResult(
          sleepAfterMinutes: .value(0), lidClosed: .value(true), hasDisplay: .null,
          restartsAfterPowerCut: .value(false), loginDoorOpen: .value(false)))
    commands.set("pmset", 0, "AC Power:\n sleep 15\n autorestart 1\n")
    commands.set("launchctl", 0, "system/com.openssh.sshd = {")
    let other = await read(commands)
    #expect(other.sleepAfterMinutes == .value(15))
    #expect(other.restartsAfterPowerCut == .value(true))
    #expect(other.loginDoorOpen == .value(true))
  }

  @Test func whatWasNotSaidIsNull() async {
    let commands = FakeCommands()
    commands.fail("pmset")
    commands.fail("launchctl")
    let nothing = await read(commands)
    #expect(nothing.sleepAfterMinutes == .null)
    #expect(nothing.restartsAfterPowerCut == .null)
    #expect(nothing.loginDoorOpen == .null)
    // A tool that failed says nothing, whatever it printed, and the battery's own part is no answer.
    commands.set("pmset", 1, laptop)
    #expect(await read(commands).sleepAfterMinutes == .null)
    commands.set("pmset", 0, "Battery Power:\n sleep 1\n autorestart 1\n")
    #expect(await read(commands).restartsAfterPowerCut == .null)
  }
}

@Suite("power.read") struct PowerTests {
  private let battery = PowerSource(
    isInternal: true, isPresent: true, onMains: false, level: 40, most: 80, minutesLeft: 90)

  @Test func theBatteryInsideIsRead() {
    #expect(
      SystemPower.state(of: [battery])
        == HostPowerState(
          onMains: .value(false), hasBattery: .value(true), percent: .value(50), source: .battery,
          minutesLeft: 90))
    var plugged = battery
    plugged.onMains = true
    #expect(SystemPower.state(of: [plugged]).onMains == .value(true))
    #expect(SystemPower.state(of: [plugged]).minutesLeft == nil)
  }

  @Test func aMacWithoutOneRunsOnMainsUntilItsBoxSaysOtherwise() {
    #expect(
      SystemPower.state(of: [])
        == HostPowerState(onMains: .value(true), hasBattery: .value(false), percent: .null))
    // The box beside a Mac is not its own battery: nothing sleeps because a lid is closed. Its level counts all the same.
    var box = battery
    box.isInternal = false
    #expect(
      SystemPower.state(of: [box])
        == HostPowerState(
          onMains: .value(false), hasBattery: .value(false), percent: .value(50), source: .ups,
          minutesLeft: 90))
    box.onMains = true
    #expect(
      SystemPower.state(of: [box])
        == HostPowerState(
          onMains: .value(true), hasBattery: .value(false), percent: .value(50), source: .ups))
  }

  @Test func theBatteryInsideGoesBeforeABoxAndOfTwoBoxesTheEmptierCounts() {
    var box = battery
    (box.isInternal, box.level) = (false, 8)
    let both = SystemPower.state(of: [box, battery])
    #expect(both.source == .battery && both.percent == .value(50))
    var other = box
    other.level = 4
    #expect(SystemPower.state(of: [box, other]).percent == .value(5))
    other.level = nil
    let unread = SystemPower.state(of: [box, other])
    #expect(unread.source == .ups && unread.percent == .null)
  }

  @Test func whatMacOSDidNotSayIsNull() {
    var silent = battery
    (silent.onMains, silent.most) = (nil, 0)
    #expect(
      SystemPower.state(of: [silent])
        == HostPowerState(
          onMains: .null, hasBattery: .value(true), percent: .null, source: .battery))
  }

  /// It is never taken for a Mac without a battery.
  @Test func aSourceOfWhichNobodyKnowsWhatItIsLeavesEverythingUnknown() {
    var unsaid = battery
    unsaid.isPresent = nil
    #expect(SystemPower.state(of: [unsaid]) == .unread)
    unsaid = battery
    unsaid.isInternal = nil
    #expect(SystemPower.state(of: [unsaid]) == .unread)
    let told = SystemPower.source(["Type": "InternalBattery", "Current Capacity": 50])
    #expect(told.isPresent == nil && told.isInternal == true)
  }

  @Test func eachReadingHasAHigherNumberThanTheOneBefore() throws {
    let numbers = (0..<100).map { _ in SystemPower.numbered { .unread }.n ?? 0 }
    #expect(numbers.first.map { $0 > 0 } == true)
    #expect(zip(numbers, numbers.dropFirst()).allSatisfy(<))
  }
}

private final class PlayedPower: PowerReading {
  let state = HostPowerState(onMains: .value(true), hasBattery: .value(true), percent: .value(80))
  let (stream, to) = AsyncStream.makeStream(of: HostPowerState.self)
  func now() -> HostPowerState { state }
  func changes() -> AsyncStream<HostPowerState> { stream }
}

@Suite("power.told") struct PowerToldTests {
  @Test func theDaemonAsksAndIsToldOfEachChangeUntilTheChannelEnds() async throws {
    let power = PlayedPower()
    let isOver = Mutex(false)
    power.to.onTermination = { _ in isOver.withLock { $0 = true } }
    let host = try TestHost(power: power)
    let wire = Wire(host.service)
    try await wire.greet()
    let asked = try await wire.call("system.power", .object([:]))
    let state = try jsonValue(power.state)
    #expect(asked["result"] == state)
    let set = try await wire.call("system.readiness", .object([:]))
    let unread = try jsonValue(ReadinessResult.unread)
    #expect(set["result"] == unread)

    var next = power.state
    next.onMains = .value(false)
    power.to.yield(next)
    let told = try #require(await wire.next())
    #expect(told["method"]?.text == "daemon.power_changed")
    let changed = try jsonValue(next)
    #expect(told["params"] == changed)
    await wire.close()
    await until { isOver.withLock { $0 } }
  }
}

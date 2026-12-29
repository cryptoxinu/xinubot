import Foundation
import HelperCore
import Testing

@testable import DaemonHost

/// The sandbox of `xinu-near` with common programs in its place.
@Suite("near.sandbox") struct NearSandboxTests {
  private let scratch: Scratch
  init() throws { scratch = try Scratch() }
  private func path(_ name: String) -> String {
    scratch.url.appending(path: name).path(percentEncoded: false)
  }

  private func inside(
    _ port: Int, _ program: String, _ arguments: [String], isThisMacOpen: Bool = false
  ) async throws -> CommandResult {
    var profile = NearSandbox.profile(program: program, script: program, port: port)
    if isThisMacOpen {
      let lines = profile.split(separator: "\n").filter { !$0.contains("(deny network-outbound") }
      profile = lines.joined(separator: "\n")
    }
    let plan = LaunchPlan(near: [program], profile: profile, data: scratch.url)
    return try #require(await SystemCommands().run(plan.program, plan.arguments + arguments))
  }
  /// Whether it succeeds inside, and outside as the control.
  private func tries(
    _ program: String, _ arguments: [String], port: Int = 9, isThisMacOpen: Bool = false
  ) async throws -> [Bool] {
    let first = try await inside(port, program, arguments, isThisMacOpen: isThisMacOpen).status == 0
    let control = try #require(await SystemCommands().run(program, arguments))
    return [first, control.status == 0]
  }

  /// This Mac stands for the device, so the line that refuses this Mac is left out here.
  @Test func onePortIsOpenAndNoOther() async throws {
    let (device, other) = (try Listener(), try Listener())
    #expect(
      try await dials("127.0.0.1", device, port: device.port, isThisMacOpen: true) == [true, true])
    #expect(
      try await dials("127.0.0.1", other, port: device.port, isThisMacOpen: true) == [false, true])
    let socket = path("gateway.sock")
    let unix = try Listener(unix: socket)
    #expect(try await tries("/usr/bin/nc", ["-w", "1", "-U", socket]) == [false, true])
    withExtendedLifetime([device, other, unix]) {}
  }

  /// Each port is a profile of its own, so one of them says little about the others.
  @Test func thisMacIsNoDeviceWithAnyPort() async throws {
    let all = try #require(SystemNetwork.interfaces()).values.flatMap(\.own).map(\.address)
    let own = try #require(all.first { $0.isV4 && !$0.isLoopback }, "this Mac stands in no network")
    for address in [NetworkAddress([127, 0, 0, 1]), own] {
      var reached: [UInt16] = []
      for _ in 0..<40 {
        let here = try Listener(on: address.bytes)
        let nc = ["-z", "-w", "5", address.text, String(here.port)]
        if try await inside(Int(here.port), "/usr/bin/nc", nc).status == 0 {
          reached.append(here.port)
        }
        withExtendedLifetime(here) {}
      }
      let target = address.isLoopback ? "loopback" : "this Mac’s network interface"
      #expect(reached == [], "TCP/IPv4 \(target), \(reached.count) of 40 ports \(reached)")
    }
  }

  /// The same port on this Mac, by each address it has. Nothing leaves it: the system hands these over inside.
  @Test func thisMacIsNoDevice() async throws {
    let all = try #require(SystemNetwork.interfaces()).values.flatMap(\.own).map(\.address)
    let own = try #require(all.first { $0.isV4 && !$0.isLoopback }, "this Mac stands in no network")
    for address in [NetworkAddress([127, 0, 0, 1]), own] {
      let here = try Listener(on: address.bytes)
      let isOpen = try await dials(address.text, here, port: here.port, isThisMacOpen: true)
      #expect(isOpen == [true, true], "without the refusal")
      // Named, so that a red test says which of the two it was: inside, or the control.
      let plain = try await dials(address.text, here, port: here.port)
      #expect(plain == [false, true])
      let mapped = try await dials("::ffff:\(address.text)", here, port: here.port)
      #expect(mapped == [false, true])
      withExtendedLifetime(here) {}
    }
  }

  /// Inside with one port open, and outside as the control. `isThisMacOpen`: without the line that refuses this Mac.
  private func dials(_ address: String, _ to: Listener, port: UInt16, isThisMacOpen: Bool = false)
    async throws -> [Bool]
  {
    let nc = ["-z", "-w", "5", address, String(to.port)]
    return try await tries("/usr/bin/nc", nc, port: Int(port), isThisMacOpen: isThisMacOpen)
  }

  @Test func noFileAndNoProgramIsOpen() async throws {
    try scratch.write("letter.txt", "Dear")
    #expect(try await tries("/bin/cat", ["/dev/null"]) == [true, true], "it runs at all")
    #expect(try await tries("/bin/cat", [path("letter.txt")]) == [false, true])
    #expect(try await tries("/bin/ls", [NSHomeDirectory()]) == [false, true])
    #expect(try await tries("/usr/bin/touch", [path("new")]) == [false, true])
    #expect(try await tries("/bin/sh", ["-c", "/usr/bin/true"]) == [false, true])
  }

  @Test func theSerialNumberOfThisMacStaysUnknown() async throws {
    let (tool, name) = ("/usr/sbin/ioreg", "IOPlatformSerialNumber")
    let words = ["-r", "-d", "1", "-c", "IOPlatformExpertDevice"]
    let control = try #require(await SystemCommands().run(tool, words))
    #expect(control.output.contains(name), "the control")
    #expect(try await !inside(9, tool, words).output.contains(name))
  }
}

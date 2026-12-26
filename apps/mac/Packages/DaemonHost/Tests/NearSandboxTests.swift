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

  private func inside(_ port: Int, _ program: String, _ arguments: [String]) async throws
    -> CommandResult
  {
    let profile = NearSandbox.profile(program: program, script: program, port: port)
    let plan = LaunchPlan(near: [program], profile: profile, data: scratch.url)
    return try #require(await SystemCommands().run(plan.program, plan.arguments + arguments))
  }
  /// Whether it succeeds inside, and outside as the control.
  private func tries(_ program: String, _ arguments: [String], port: Int = 9) async throws -> [Bool]
  {
    let first = try await inside(port, program, arguments).status == 0
    let control = try #require(await SystemCommands().run(program, arguments))
    return [first, control.status == 0]
  }

  /// This Mac stands for the device here. That the same port of this Mac is open is no aim of the profile: see `NearSandbox`.
  @Test func onePortIsOpenAndNoOther() async throws {
    let (device, other) = (try Listener(), try Listener())
    func dials(_ listener: Listener) async throws -> [Bool] {
      let nc = ["-z", "-w", "5", "127.0.0.1", String(listener.port)]
      return try await tries("/usr/bin/nc", nc, port: Int(device.port))
    }
    #expect(try await dials(device) == [true, true])
    #expect(try await dials(other) == [false, true])
    let socket = path("gateway.sock")
    let unix = try Listener(unix: socket)
    #expect(try await tries("/usr/bin/nc", ["-w", "1", "-U", socket]) == [false, true])
    withExtendedLifetime([device, other, unix]) {}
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

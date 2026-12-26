import Foundation
import HelperCore
import HelperTestSupport
import Testing

@testable import Placer

struct PlaceNamesTests {
  private static let browser = "/Applications/Google Chrome.app"

  @Test func theNamesFollowFromTheSignatureOfTheProgram() throws {
    let names = try #require(
      PlaceNames(Signature(identifier: "org.example.bot.place", team: "EXAMPLE123")))
    #expect(names.team == "EXAMPLE123")
    #expect(names.place == "org.example.bot.place")
    #expect(names.host == "org.example.bot.host")
    #expect(names.agent == "org.example.bot.host.agent")
  }

  @Test func aProgramWithoutATeamOrUnderAnotherNameHasNone() {
    #expect(PlaceNames(nil) == nil)
    #expect(PlaceNames(Signature(identifier: "org.example.place", team: nil)) == nil)
    #expect(PlaceNames(Signature(identifier: "org.example.place", team: "")) == nil)
    #expect(PlaceNames(Signature(identifier: "org.example.host", team: "EXAMPLE123")) == nil)
    #expect(PlaceNames(Signature(identifier: ".place", team: "EXAMPLE123")) == nil)
    // The program that runs the tests is none of ours.
    #expect(PlaceNames.ofThisProgram() == nil)
  }

  @Test func aSignatureIsReadAsItStandsInTheFile() async throws {
    let scratch = try Scratch()
    let program = scratch.url.appending(path: "xinu-place")
    try FileManager.default.copyItem(at: URL(filePath: "/usr/bin/true"), to: program)
    let words = ["--force", "--sign", "-", "--identifier", "org.example.place", path(program)]
    let signed = await SystemCommands(patience: 60).run("/usr/bin/codesign", words)
    try #require(signed?.status == 0)
    #expect(Signature(at: path(program)) == Signature(identifier: "org.example.place", team: nil))
    withExtendedLifetime(scratch) {}
  }

  /// A program of a real team, as every one of GitHub's Macs has it.
  @Test(
    .enabled(
      if: FileManager.default.fileExists(atPath: browser), "no Chrome; runs on GitHub's Mac"))
  func aTeamIsReadFromARealSignature() {
    #expect(
      Signature(at: Self.browser) == Signature(identifier: "com.google.Chrome", team: "EQHXZ8M8AV"))
  }
}

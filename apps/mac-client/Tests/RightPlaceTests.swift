import Testing

@testable import XinuMac

/// Rule 1 of L35.
@Suite struct RightPlaceTests {
  private let info = ["XinuTeam": "TEAM123456", "CFBundleIdentifier": "dev.example.xinubot.client"]

  @Test(arguments: ["/Applications/Xinu Bot.app", "/Applications/Second/Xinu Bot.app"])
  func theAppRunsFromApplications(_ path: String) {
    var asked: [String] = []
    let refusal = RightPlace.refusal(path: path, info: info) {
      asked = [$0, $1]
      return true
    }
    #expect(refusal == nil)
    #expect(
      asked == [
        path,
        "anchor apple generic and identifier \"dev.example.xinubot.client\""
          + " and certificate leaf[subject.OU] = \"TEAM123456\"",
      ])
  }

  @Test(arguments: [
    "/Volumes/Xinu Bot/Xinu Bot.app", "/Users/someone/Applications/Xinu Bot.app",
    "/private/var/folders/x/AppTranslocation/y/d/Xinu Bot.app", "/Applications/a/b/Xinu Bot.app",
    "/Applications/../Xinu Bot.app", "/Applications//Xinu Bot.app", "/Applications/Xinu Bot 2.app",
    "/Applications2/Xinu Bot.app", "/Applications", "",
  ])
  func fromAnywhereElseItSaysWhereItBelongs(_ path: String) {
    let refusal = RightPlace.refusal(path: path, info: info) { _, _ in true }
    #expect(refusal?.contains("Move it there") == true)
  }

  /// A build that nobody signed knows no team, and one that was changed is not whole.
  @Test func onlyWithItsSignature() {
    let path = "/Applications/Xinu Bot.app"
    let changed = RightPlace.refusal(path: path, info: info) { _, _ in false }
    #expect(changed?.contains("does not match its signature") == true)
    for unsigned in [["XinuTeam": "", "CFBundleIdentifier": "x.client"], ["XinuTeam": "T"], [:]] {
      #expect(RightPlace.refusal(path: path, info: unsigned) { _, _ in true } == changed)
    }
    #expect(RightPlace.refusal(path: path, info: nil) { _, _ in true } == changed)
  }
}

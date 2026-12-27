import XCTest

/// The owner's own texts and voices, in the running app.
final class FilesUITests: DemoCase {
  func testATextIsChangedAndTakenBack() {
    start("talks", ["XINU_OPEN": "file.owner/STANDING.md"])
    see("file.text")
    tap("file.text")
    app.typeText("Be brief. ")
    tap("file.save")
    see("file.saved")
    tap("file.history")
    see("history")
    app.buttons.matching(NSPredicate(format: "identifier BEGINSWITH 'history.c'")).firstMatch.tap()
    tap("history.ask")
    see("history.revert")
    picture("history")
    tap("history.revert")
    isGone("history.revert")
  }

  func testAVoiceAsksWhoWroteATextBeforeItLearnsFromIt() {
    start("talks", ["XINU_OPEN": "voice.personal-friend"])
    see("voice.needs")
    picture("voice")
    tap("sample.open")
    tap("sample.text")
    app.typeText("See you at the lake on Sunday then")
    tap("sample.add")
    tap("sample.no")
    isGone("sample.yes")
  }

  func testWhoHearsWhichVoice() {
    start("talks", ["XINU_OPEN": "audiences"])
    see("audience.personal.*.friend")
    picture("audiences")
  }
}

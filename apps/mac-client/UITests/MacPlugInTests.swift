import XCTest

/// The plug-ins in the window of the Mac: the same pages beside the list of the bots, with the signature over them.
@MainActor
final class MacPlugInTests: MacCase {
  func testInstallingOneAndTurningASkillOn() throws {
    try start("scene.plug_ins", at: "you")
    try see("you.plug_ins").click()
    try see("plug_ins.garden-helper")
    picture("mac-plug-ins")
    try see("plug_ins.garden-helper").click()
    try see("plug_in.promise")
    picture("mac-plug-in-waits")
    try see("plug_in.sign").click()
    try see("signing.sheet")
    picture("mac-plug-in-sheet")
    try see("signing.approve").click()
    isGone("signing.sheet")
    try wait("it is installed, and nothing is on") {
      element("plug_in.state").exists && says("Nothing is on")
    }
    picture("mac-plug-in-installed")
    try see("header.back").click()
    try see("plug_ins.garden-helper")
  }

  func testAnUpdateInTheDark() throws {
    try start("scene.plug_ins.update", at: "you", "", ["XINU_DARK": "1"])
    try see("you.plug_ins").click()
    try see("plug_ins.garden-helper").click()
    try see("plug_in.update")
    picture("mac-plug-in-update-dark")
  }

  private func says(_ words: String) -> Bool {
    let state = element("plug_in.state")
    return state.label == words || state.value as? String == words
  }

  private func picture(_ name: String) {
    let attachment = XCTAttachment(screenshot: app.windows.firstMatch.screenshot())
    attachment.name = name
    attachment.lifetime = .keepAlways
    add(attachment)
  }
}

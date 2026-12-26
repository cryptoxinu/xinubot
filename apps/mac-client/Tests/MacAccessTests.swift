import AppKit
import Look
import SwiftUI
import Testing
import XinuCompat
import XinuFeatures

@testable import XinuMac

/// Rule 31 of L35, in the whole window: what something lies over gets no key. They stand in the suite of the other
/// windows, because only one window at a time may have the size of the letters. The rest of the rule is in `UITests`.
extension WindowTests {
  /// Behind a decision to sign no key arrives.
  @Test func nothingBehindADecisionIsInReach() async throws {
    let app = try await TestWindow()
    app.desk.open("mara")
    try await app.settle()
    app.desk.search()
    try await app.wait("the search has the keyboard") { app.window.firstResponder is NSTextView }
    app.desk.signFirst()
    try await app.wait("the sheet is there") { app.desk.isSigning }
    try await app.settle()
    #expect(!(app.window.firstResponder is NSTextView), "the search still takes what is typed")
  }

  /// A panel that needs the room of the talk takes its keyboard too, and gives it back.
  @Test func nothingBehindAPanelIsInReach() async throws {
    defer { TextSize.shared.show(1) }
    let app = try await TestWindow()
    app.window.setContentSize(CGSize(width: 900, height: 600))
    TextSize.shared.show(2)
    try await app.wait("the composer has the keyboard") {
      app.window.firstResponder is NSTextView
    }
    app.desk.togglePanel(Desk.computer)
    try await app.wait("the talk is out of reach") {
      !(app.window.firstResponder is NSTextView)
    }
    app.press("x", code: 7)
    try await app.settle()
    app.desk.closePanel()
    try await app.wait("the composer has it again") { app.window.firstResponder is NSTextView }
    #expect((app.window.firstResponder as? NSTextView)?.string == "")
  }

  /// Whoever asks the system for more contrast gets it: the second colour of text and the lines are darker then.
  @Test(arguments: [ColorScheme.light, .dark]) func moreContrastIsHeard(_ scheme: ColorScheme) {
    var usual = EnvironmentValues()
    usual.colorScheme = scheme
    var more = usual
    more._colorSchemeContrast = .increased
    for colour in [Tint.text2, Tint.hairline] {
      #expect(colour.resolve(in: more).opacity > colour.resolve(in: usual).opacity + 0.1)
    }
  }
}

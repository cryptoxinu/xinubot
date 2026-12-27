import XCTest

/// Sound stays in memory. The app itself looks through all of its container after each way in which a turn can end. The
/// microphone of the demo is an invented one: what the real one does is on `evals/live/speech-check.md`, and
/// `BannedApiTests` finds whatever could write its sound to a file.
@MainActor
final class NoAudioOnDiskTests: MacCase {
  private func talk() throws {
    try start("talks", at: "bot.poppy", "", ["XINU_HEARS": "The boat at noon", "XINU_FACTS": "1"])
    try see("composer.talk")
  }
  private func startOrStop() { app.typeKey("t", modifierFlags: [.shift, .command]) }

  private func fact(_ name: String) throws -> Int? {
    // A Mac has the words of a text as its value.
    let line = try see("demo.facts")
    let words = "\(line.label) \(line.value as? String ?? "")".split(separator: " ")
    return words.first { $0.hasPrefix("\(name)=") }.flatMap { Int($0.dropFirst(name.count + 1)) }
  }
  private func hasNoSound(_ line: UInt = #line) throws {
    try wait("it looked") { try fact("files") ?? 0 > 0 }
    // Two looks later it is not one from before.
    RunLoop.current.run(until: Date(timeIntervalSinceNow: 1))
    XCTAssertEqual(try fact("sounds"), 0, line: line)
  }

  func testAfterATurnThatEndedOrWasTakenBack() throws {
    try talk()
    startOrStop()
    try see("composer.talk.cancel")
    try hasNoSound()
    escape()
    isGone("composer.talk.cancel")
    try hasNoSound()
    startOrStop()
    try see("composer.talk.cancel")
    startOrStop()
    try see("composer.send")
    try hasNoSound()
  }

  func testAfterACrash() throws {
    try talk()
    startOrStop()
    try see("composer.talk.cancel")
    app.terminate()
    try talk()
    try hasNoSound()
  }
}

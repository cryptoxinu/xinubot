import Foundation
import Testing
import XinuProtocol
import XinuSync

@testable import XinuRooms

/// The owner's look at a camera (R-639), as the app does its part of it.
@MainActor @Suite struct CameraTests {
  private final class Speaker: LookSound {
    var played: [Data] = []
    var stops = 0
    func play(_ samples: Data) { played.append(samples) }
    func stop() { stops += 1 }
  }

  @Test func theTileShowsThePictureSwitch() {
    #expect(HouseWords.state(open(picture: false).1) == "Picture off")
    #expect(HouseWords.state(open().1) == "Picture on")
  }

  /// One grey point.
  private static let jpeg =
    "/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/wAALCAABAAEBAREA/8QAHwAAAQUBAQEBAQEAAAAAAAAAAAECAwQFBgcICQoL/8QAtRAAAgEDAwIEAwUFBAQAAAF9AQIDAAQRBRIhMUEGE1FhByJxFDKBkaEII0KxwRVS0fAkM2JyggkKFhcYGRolJicoKSo0NTY3ODk6Q0RFRkdISUpTVFVWV1hZWmNkZWZnaGlqc3R1dnd4eXqDhIWGh4iJipKTlJWWl5iZmqKjpKWmp6ipqrKztLW2t7i5usLDxMXGx8jJytLT1NXW19jZ2uHi4+Tl5ufo6erx8vP09fb3+Pn6/9oACAEBAAA/ACv/2Q=="

  private let clock = HeldClock()
  private let speaker = Speaker()

  private func open(picture: Bool = true) -> (StandInHouse, HousePart, CameraLook) {
    var house = SampleHouse()
    house.part("Porch", .camera, [(.camera, .string("present"))])
    house.change("Porch") { $0.look = HouseLookable(rev: 4, picture: picture, sound: false) }
    let host = StandInHouse(house.view)
    return (host, house.view.parts[0], CameraLook(host: host, clock: clock, speaker: speaker))
  }

  /// Taps, and waits until the camera shows something.
  private func shows(_ host: StandInHouse, _ part: HousePart, _ look: CameraLook) async throws
    -> String
  {
    look.begin(part)
    try await eventually("it was asked for") { host.looks.count == 1 }
    let id = host.looks[0].id
    host.show(HouseFrame(look: id, n: 1, picture: Self.jpeg))
    try await eventually("it is shown") { look.state == .showing }
    return id
  }

  @Test func aTapIsOneLookAtTheCameraAsItsTileShowsIt() async throws {
    let (host, part, look) = open()
    #expect(host.looks.isEmpty, "nothing begins by itself")
    let id = try await shows(host, part, look)
    #expect(host.looks[0].part == part.id && host.looks[0].rev == 4)
    #expect(look.picture != nil)
    host.show(HouseFrame(look: id, n: 2, sound: "AAAB"))
    try await eventually("it is heard") { speaker.played.count == 1 }
    try await eventually("it waits to say that it is open") {
      clock.waits.contains(CameraLook.beat)
    }
    clock.pass(CameraLook.beat)
    try await eventually("it has said it") { host.kepts == [id] }
    look.end()
    #expect(look.state == .idle && look.picture == nil && speaker.stops == 1)
    try await eventually("the server knows") { host.closed == [id] }
    look.begin(part)
    try await eventually("one more tap is another look") { host.looks.count == 2 }
    #expect(host.looks[1].id != id)
    look.end()
  }

  @Test func aCameraThatIsOffIsNotAskedFor() {
    let (host, part, look) = open(picture: false)
    look.begin(part)
    #expect(look.state == .idle && host.looks.isEmpty)
  }

  @Test(arguments: [HouseFrame.Over.time, .changed, .camera, .away, .unseen])
  func itsEndTakesThePictureAwayAndSaysWhy(over: HouseFrame.Over) async throws {
    let (host, part, look) = open()
    let id = try await shows(host, part, look)
    host.show(HouseFrame(look: id, n: 2, over: over))
    try await eventually("it is over") { !look.isOn }
    #expect(look.state == CameraLook.state(after: over) && look.picture == nil)
    #expect(host.closed.isEmpty, "the server has ended it itself")
  }

  /// The last picture must not stay as if it were now.
  @Test func aLostConnectionTakesThePictureAway() async throws {
    let (host, part, look) = open()
    _ = try await shows(host, part, look)
    host.keeping = .notSent
    try await eventually("it waits") { clock.waits.contains(CameraLook.beat) }
    clock.pass(CameraLook.beat)
    try await eventually("it is over") { !look.isOn }
    #expect(look.picture == nil)
  }

  @Test(arguments: [true, false])
  func aPendingHeartbeatCannotKeepPictureOrSoundAlive(expired: Bool) async throws {
    let (host, part, look) = open()
    host.lookUntil = SampleHouse.evening + 4_000
    host.holdsKeep = true
    defer {
      host.keepWait?.resume()
      look.end()
    }
    let id = try await shows(host, part, look)
    host.show(HouseFrame(look: id, n: 2, sound: "AAAB"))
    try await eventually("the camera is heard") { speaker.played.count == 1 }
    try await eventually("it waits") { clock.waits.contains(CameraLook.beat) }
    clock.pass(CameraLook.beat)
    try await eventually("the heartbeat is outstanding") { host.keepWait != nil }
    if expired {
      try await eventually("the returned deadline is armed") { clock.waits.contains(.seconds(4)) }
      clock.pass(.seconds(4))
    } else {
      // A finished AsyncStream can still deliver buffered sound.
      host.show(HouseFrame(look: id, n: 3, sound: "AAAA"))
      host.feed.endLooks()
      #expect(!look.isOn && look.picture == nil && speaker.stops == 1)
    }
    try await eventually("the look ends without a reply") { !look.isOn }
    #expect(look.picture == nil && speaker.stops == 1)
    #expect(look.state == CameraLook.state(after: expired ? .time : .unseen))
    #expect(host.kepts == [id])
    #expect(speaker.played.count == 1)
  }

  @Test func anAlreadyExpiredAnswerEndsAtOnce() async throws {
    let (host, part, look) = open()
    host.lookUntil = SampleHouse.evening
    look.begin(part)
    try await eventually("it is over") { look.state == CameraLook.state(after: .time) }
    #expect(look.picture == nil && speaker.stops == 1 && host.kepts.isEmpty)
  }

  @Test(arguments: [HouseFrame.Over.changed, .away, .closed, .time])
  func explicitEndStopsQueuedMediaImmediately(over: HouseFrame.Over) async throws {
    let (host, part, look) = open()
    let id = try await shows(host, part, look)
    host.show(HouseFrame(look: id, n: 2, sound: "AAAB"))
    try await eventually("the speaker started") { speaker.played.count == 1 }
    // Keep the main actor until the end arrives, so neither queued piece can be consumed yet.
    host.show(HouseFrame(look: id, n: 3, sound: "AAAA"))
    host.show(HouseFrame(look: id, n: 4, picture: Self.jpeg))
    host.show(HouseFrame(look: id, n: 5, over: over))
    #expect(look.state == CameraLook.state(after: over))
    #expect(look.picture == nil && speaker.stops == 1)
    host.feed.endLooks()
    #expect(look.state == CameraLook.state(after: over))
    look.begin(part)
    try await eventually("a fresh tap opens again") { host.looks.count == 2 }
    #expect(speaker.played.count == 1 && speaker.stops == 1)
    look.end()
  }

  @Test func aTapCarriesTheScreenFromBeforeTheAskRuns() async throws {
    let (host, part, look) = open()
    host.lookScreen = "first"
    look.begin(part)
    host.lookScreen = "second"
    try await eventually("the tap is sent") { host.looks.count == 1 }
    #expect(host.looks.first?.screen == "first")
    look.end()
  }

  @Test func whatIsRefusedSaysWhy() async throws {
    let (host, part, look) = open()
    host.looking = .success(.conflict)
    look.begin(part)
    try await eventually("it is refused") { !look.isOn }
    #expect(look.state == .over("The camera was changed. Tap once more."))
    host.looking = .failure(.refused(.houseNotHome))
    look.begin(part)
    try await eventually("it is refused") { look.state == .over("The server is not at home.") }
  }
}

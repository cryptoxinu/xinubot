import Foundation
import Testing

@testable import XinuDemo

/// What `NoAudioOnDiskTests` in both apps relies on: it finds sound whatever the file is called, and nothing else.
@Suite struct SoundFilesTests {
  @Test func itFindsSoundUnderAnyNameAndInAnyFolder() throws {
    let place = URL.temporaryDirectory.appending(path: "sounds-\(UUID().uuidString)")
    defer { try? FileManager.default.removeItem(at: place) }
    let deep = place.appending(path: "a/.b")
    try FileManager.default.createDirectory(at: deep, withIntermediateDirectories: true)
    let sounds: [(String, String)] = [
      ("take.wav", ""), ("one", "RIFF....WAVEfmt "), ("two.txt", "caff\u{0}\u{1}"),
      ("three", "....ftypM4A "), ("four", "FORM....AIFFCOMM"), ("five", "ID3\u{3}"),
    ]
    let others = [
      ("store.db", "SQLite format 3"), ("film", "....ftypmp42"), ("page", "RIFF....WEBP"),
    ]
    for (name, head) in sounds + others {
      try Data(head.utf8).write(to: deep.appending(path: name))
    }
    let found = SoundFiles.look(in: [place])
    #expect(Set(found.sounds) == Set(sounds.map(\.0)))
    #expect(found.looked == sounds.count + others.count)
  }
}

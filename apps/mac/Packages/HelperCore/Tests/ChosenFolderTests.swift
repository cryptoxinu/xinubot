import Foundation
import HelperTestSupport
import Testing
import XinuProtocol

@testable import HelperCore

/// Without a link on the way, as the panel gives it. `resolvingSymlinksInPath` leaves out `/private`, and `/var` is a link.
private func realFolder() throws -> URL {
  let real = try #require(realpath(URL.forTests.path(percentEncoded: false), nil))
  defer { free(real) }
  return URL(filePath: String(cString: real), directoryHint: .isDirectory)
}

@Test func chosenFolderIsPinnedAndCanBeWithdrawn() async throws {
  let storage = MemoryStorage()
  let state = try StateBox(storage: storage)
  let root = try realFolder().appending(path: UUID().uuidString)
  let fm = FileManager.default
  try fm.createDirectory(at: root, withIntermediateDirectories: true)
  defer { try? fm.removeItem(at: root) }
  let file = root.appending(path: "note.txt")
  try Data("one".utf8).write(to: file)
  let folders = ChosenFolders(state: state)
  let choice = try folders.choose(root, changing: false)
  let again = try ChosenFolders(state: StateBox(storage: storage))
  #expect(again.choices == [choice])
  let place = Place(folderId: choice.folderId, relPath: "note.txt")
  let bytes = try await again.handle(
    .filesRead, jsonValue(FileReadParams(place: place, offset: 0, length: 3)))
  #expect(try fromJSON(FileReadResult.self, bytes).data == Data("one".utf8).base64EncodedString())
  await #expect(throws: HelperFailure.self) {
    try await folders.handle(.filesTrash, jsonValue(FileStatParams(place: place)))
  }
  var folder = root.appending(path: "private")
  try fm.createDirectory(at: folder, withIntermediateDirectories: false)
  try Data("hidden".utf8).write(to: folder.appending(path: "inside.txt"))
  var attributes = URLResourceValues()
  attributes.isHidden = true
  try folder.setResourceValues(attributes)
  let hidden = Place(folderId: choice.folderId, relPath: "private/inside.txt")
  await #expect(throws: HelperFailure.self) {
    try await folders.handle(.filesStat, jsonValue(FileStatParams(place: hidden)))
  }
  try fm.createSymbolicLink(at: root.appending(path: "link"), withDestinationURL: root)
  for name in ["link/note.txt", "../note.txt", "/note.txt", ".ssh/key"] {
    let params = FileStatParams(place: Place(folderId: choice.folderId, relPath: name))
    await #expect(throws: HelperFailure.self) {
      try await folders.handle(.filesStat, jsonValue(params))
    }
  }
  try fm.linkItem(at: file, to: root.appending(path: "second"))
  await #expect(throws: HelperFailure.self) {
    try await folders.handle(
      .filesRead, jsonValue(FileReadParams(place: place, offset: 0, length: 3)))
  }
  try folders.remove(choice.folderId)
  #expect(folders.choices.isEmpty)
  await #expect(throws: HelperFailure.self) {
    try await folders.handle(.filesStat, jsonValue(FileStatParams(place: place)))
  }
}

@Test func chosenFolderOnlyReplacesTheVersionThatWasRead() async throws {
  let root = try realFolder().appending(path: UUID().uuidString)
  let fm = FileManager.default
  try fm.createDirectory(at: root, withIntermediateDirectories: true)
  defer { try? fm.removeItem(at: root) }
  let folders = ChosenFolders(state: try StateBox(storage: MemoryStorage()))
  let choice = try folders.choose(root, changing: true)
  let place = Place(folderId: choice.folderId, relPath: "first.txt")
  let bytes = Data("before".utf8)
  var write = FileWriteParams(
    place: place, data: bytes.base64EncodedString(), expectedSha256: .null)
  let answer = try await folders.handle(.filesWrite, jsonValue(write))
  let digest = try fromJSON(FileWriteResult.self, answer).sha256
  write.data = Data("after".utf8).base64EncodedString()
  let missing = try jsonValue(write)
  await #expect(throws: HelperFailure.self) { try await folders.handle(.filesWrite, missing) }
  write.expectedSha256 = .value(digest)
  let saved = try jsonValue(write)
  let lock = root.appending(path: "~$first.txt")
  try Data().write(to: lock)
  await #expect(throws: HelperFailure.self) { try await folders.handle(.filesWrite, saved) }
  try fm.removeItem(at: lock)
  _ = try await folders.handle(.filesWrite, saved)
  await #expect(throws: HelperFailure.self) { try await folders.handle(.filesWrite, saved) }
  let result = try Data(contentsOf: root.appending(path: "first.txt"))
  #expect(result == Data("after".utf8))
  let other = Place(folderId: choice.folderId, relPath: "second.txt")
  try bytes.write(to: root.appending(path: "second.txt"))
  let rootPlace = Place(folderId: choice.folderId, relPath: "")
  func page(_ offset: Int) async throws -> FileListResult {
    let request = try jsonValue(FileListParams(place: rootPlace, offset: offset, limit: 1))
    let value = try await folders.handle(.filesList, request)
    return try fromJSON(FileListResult.self, value)
  }
  let first = try await page(0)
  let second = try await page(1)
  #expect(first.truncated == true && second.truncated == false)
  #expect(first.entries?.count == 1 && second.entries?.count == 1)
  #expect(first.entries != second.entries)
  let move = try jsonValue(FileMoveParams(from: place, to: other))
  await #expect(throws: HelperFailure.self) { try await folders.handle(.filesMove, move) }
}

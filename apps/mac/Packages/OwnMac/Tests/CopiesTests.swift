import Darwin
import Foundation
import Synchronization
import Testing

@testable import MacCore
@testable import OwnMac

@Suite("copies.whole_set") struct CopiesTests {
  private let scratch: Scratch
  private let guest: GuestFolder

  init() throws {
    scratch = try Scratch()
    guest = GuestFolder(root: scratch.url)
    try write("first", to: guest.live)
  }

  private func write(_ word: String, to folder: URL) throws {
    try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
    for part in GuestFolder.parts {
      try Data("\(word) \(part)".utf8).write(to: folder.appending(path: part))
    }
  }

  /// The word that all files of the set hold, or what is wrong with them.
  private static func read(_ folder: URL) -> String {
    let words = GuestFolder.parts.map { part -> String in
      guard let data = try? Data(contentsOf: folder.appending(path: part)) else { return "missing" }
      let text = String(decoding: data, as: UTF8.self)
      return text.hasSuffix(" \(part)") ? String(text.dropLast(part.count + 1)) : "another file"
    }
    return Set(words).count == 1 ? words[0] : "a mixture: \(words)"
  }

  private var leftovers: [String] {
    get throws {
      let all = try FileManager.default.subpathsOfDirectory(atPath: scratch.url.path())
      return all.filter { $0.contains(".new-") }
    }
  }

  @Test func aCopyIsEverythingThatStartsTogetherAndStaysAsItWas() throws {
    #expect(guest.kept.isEmpty)
    try guest.take(.setup)
    try write("second", to: guest.live)
    #expect(guest.kept == [.setup])
    #expect(Self.read(guest.folder(of: .setup)) == "first")
    try guest.goBack(to: .setup)
    #expect(Self.read(guest.live) == "first" && guest.kept == [.setup])
    #expect(try leftovers.isEmpty)
  }

  /// At each step the program could be killed. What another one finds then is looked at in that moment.
  @Test func cutAfterAnyFileTheOldSetStillStands() throws {
    try guest.take(.setup)
    try write("second", to: guest.live)
    let seen = Mutex<[String]>([])
    var watched = guest
    watched.step = { [copy = guest.folder(of: .setup)] step in
      seen.withLock { $0.append("\(step): \(Self.read(copy))") }
    }
    try watched.take(.setup)
    #expect(
      seen.withLock { $0 } == [
        "disk.img: first", "aux.img: first", "machine.json: first", "swapped: second",
      ])

    try write("third", to: guest.live)
    seen.withLock { $0 = [] }
    watched.step = { [live = guest.live] step in
      seen.withLock { $0.append("\(step): \(Self.read(live))") }
    }
    try watched.goBack(to: .setup)
    #expect(
      seen.withLock { $0 } == [
        "disk.img: third", "aux.img: third", "machine.json: third", "swapped: second",
      ])
  }

  @Test(arguments: GuestFolder.parts + ["swapped"])
  func whatACutLeavesIsRemovedAndTheNextOneIsWhole(at last: String) throws {
    struct Cut: Error {}
    try guest.take(.setup)
    try write("second", to: guest.live)
    var cut = guest
    cut.step = { if $0 == last { throw Cut() } }
    #expect(throws: Cut.self) { try cut.take(.setup) }
    #expect(try !leftovers.isEmpty)
    #expect(Self.read(guest.folder(of: .setup)) == (last == "swapped" ? "second" : "first"))
    try guest.clean()
    #expect(try leftovers.isEmpty)
    #expect(Self.read(guest.live) == "second")
    #expect(throws: Cut.self) { try cut.take(.setup) }
    try guest.take(.setup)
    #expect(Self.read(guest.folder(of: .setup)) == "second")
    #expect(try leftovers.isEmpty)
  }

  @Test func aSetWithAHoleOrALinkIsNoSet() throws {
    #expect(throws: CopyFault.notWhole) { try guest.goBack(to: .setup) }
    let part = guest.live.appending(path: GuestFolder.startStorage)
    try FileManager.default.removeItem(at: part)
    #expect(throws: CopyFault.notWhole) { try guest.take(.setup) }
    try FileManager.default.createSymbolicLink(
      at: part, withDestinationURL: guest.live.appending(path: GuestFolder.disk))
    #expect(throws: CopyFault.notWhole) { try guest.take(.setup) }
    #expect(guest.kept.isEmpty)
    #expect(try leftovers.isEmpty)
  }

  @Test func aNewDiskTakesItsVolumeButForTheCopiesAndTheRest() throws {
    #expect(GuestFolder.newDiskBytes(onVolumeOf: nil) == 50 << 30, "in the data folder")
    #expect(GuestFolder.newDiskBytes(onVolumeOf: 64_000_000_000) == 50 << 30)
    #expect(GuestFolder.newDiskBytes(onVolumeOf: 20_000_000_000) == 50 << 30)
    #expect(GuestFolder.newDiskBytes(onVolumeOf: 250_000_000_000) == 223 << 30)
  }

  @Test func theLengthOfADiskIsReadFromTheOneThatStands() throws {
    let new = GuestFolder(root: scratch.url.appending(path: "vm/work"))
    #expect(new.diskBytes == nil)
    let disk = guest.live.appending(path: GuestFolder.disk)
    #expect(truncate(disk.path(), 50 << 30) == 0)
    #expect(guest.diskBytes == 50 << 30, "an older one stays as it was made")
  }

  @Test func aGuestIsNoneUntilItIsWholeAndThenItHasItsCopy() throws {
    let new = GuestFolder(root: scratch.url.appending(path: "vm/work"))
    try new.begin()
    try write("made", to: new.fresh)
    try Data("Apple's".utf8).write(to: new.image)
    #expect(!new.isMade && new.kept.isEmpty)
    let seen = Mutex<[Bool]>([])
    var watched = new
    watched.step = { [new] _ in
      // Whenever it is cut, a guest that stands has its copy.
      seen.withLock { $0.append(!new.isMade || new.kept == [.setup]) }
    }
    try watched.finish()
    #expect(seen.withLock { !$0.isEmpty && !$0.contains(false) })
    #expect(
      new.isMade && Self.read(new.live) == "made" && Self.read(new.folder(of: .setup)) == "made")
    let left = try FileManager.default.contentsOfDirectory(atPath: new.root.path()).sorted()
    #expect(left == ["copies", "live"])
    // The one that stands is never begun anew.
    #expect(throws: CopyFault.self) { try new.begin() }
    #expect(Self.read(new.live) == "made")
  }

  @Test func aSetupCopySurvivesAnInterruptedPublication() throws {
    struct Cut: Error {}
    var new = GuestFolder(root: scratch.url.appending(path: "vm/work"))
    try new.begin()
    try write("made", to: new.fresh)
    new.step = { if $0 == "copied" { throw Cut() } }
    #expect(throws: Cut.self) { try new.finish() }
    #expect(!new.isMade && new.kept == [.setup])
    #expect(throws: CopyFault.self) { try new.begin() }
    #expect(try GuestFolder.sweep(new.root.deletingLastPathComponent()).isEmpty)
    #expect(Self.read(new.folder(of: .setup)) == "made")
    try new.goBack(to: .setup)
    #expect(Self.read(new.live) == "made")
  }

  /// The program can be killed at any of these places. The guest is whole there, so it stands after the next look.
  @Test(arguments: ["nothing", "half", "copy"])
  func aGuestThatWasWholeGetsItsLastSteps(_ copied: String) throws {
    let vm = scratch.url.appending(path: "vm")
    let new = GuestFolder(root: vm.appending(path: "work"))
    try new.begin()
    try write("made", to: new.fresh)
    let copy = new.folder(of: .setup)
    let copies = copy.deletingLastPathComponent()
    try FileManager.default.createDirectory(at: copies, withIntermediateDirectories: false)
    if copied == "half" {
      let half = copies.appending(path: ".new-setup")
      try FileManager.default.createDirectory(at: half, withIntermediateDirectories: false)
      try Data("made".utf8).write(to: half.appending(path: GuestFolder.disk))
    }
    if copied == "copy" { try write("made", to: copy) }
    #expect(new.state == .unpublished && !new.isMade)
    let removed = try GuestFolder.sweep(vm) { _ in Issue.record("the password must stay") }
    #expect(removed.isEmpty && new.state == .complete)
    #expect(Self.read(new.live) == "made" && Self.read(copy) == "made")
    let left = try FileManager.default.subpathsOfDirectory(atPath: new.root.path())
    #expect(left.count == 9 && !left.contains { $0.contains(".new-") })
  }

  @Test func whatIsNotWholeOrNotOursIsNeverPublished() throws {
    let vm = scratch.url.appending(path: "vm")
    for what in ["a part is gone", "a live set", "a file of somebody", "another copy"] {
      let new = GuestFolder(root: vm.appending(path: what))
      try write("made", to: new.fresh)
      try write("kept", to: new.folder(of: .setup))
      switch what {
      case "a part is gone":
        try FileManager.default.removeItem(at: new.fresh.appending(path: GuestFolder.machine))
      case "a live set":
        try FileManager.default.createDirectory(at: new.live, withIntermediateDirectories: false)
      case "a file of somebody": try Data().write(to: new.root.appending(path: "letter"))
      default: try write("run", to: new.folder(of: .beforeRun))
      }
      #expect(new.state == .damaged, "\(what)")
    }
    let before = try FileManager.default.subpathsOfDirectory(atPath: vm.path()).sorted()
    #expect(try GuestFolder.sweep(vm).isEmpty)
    #expect(try FileManager.default.subpathsOfDirectory(atPath: vm.path()).sorted() == before)
  }

  /// A making that was cut short leaves up to 54 GB, and no guest that anybody could delete.
  @Test func aSweepTakesWhatNeverStoodAndNothingElse() throws {
    let vm = scratch.url.appending(path: "vm")
    func guest(_ name: String) -> GuestFolder { GuestFolder(root: vm.appending(path: name)) }
    #expect(try GuestFolder.sweep(vm).isEmpty, "there is no folder yet")
    try guest("begun").begin()
    try guest("loaded").reserve()
    try Data("half of Apple's".utf8).write(to: guest("loaded").image)
    try guest("reserved").reserve()
    let (stands, damaged) = (guest("stands"), guest("damaged"))
    try write("mine", to: stands.live)
    try stands.take(.setup)
    try Data("half".utf8).write(to: stands.image)
    // A part of it is gone. That is for the owner to look at.
    try write("mine", to: damaged.live)
    try FileManager.default.removeItem(
      at: damaged.live.appending(path: GuestFolder.startStorage))
    #expect(try GuestFolder.sweep(vm).sorted() == ["begun", "loaded", "reserved"])
    #expect(
      try FileManager.default.contentsOfDirectory(atPath: vm.path()).sorted()
        == ["damaged", "stands"])
    #expect(stands.kept == [.setup] && Self.read(stands.live) == "mine")
    #expect(!FileManager.default.fileExists(atPath: stands.image.path()))
    #expect(
      FileManager.default.fileExists(atPath: damaged.live.appending(path: GuestFolder.disk).path()))
  }

  @Test func deletionMustBeAbleToInspectTheGuest() throws {
    let disk = guest.live.appending(path: GuestFolder.disk)
    let blocked = GuestFolder(root: disk.appending(path: "personal", directoryHint: .isDirectory))
    #expect(throws: CopyFault.system("lstat", ENOTDIR)) {
      try blocked.delete { _ in Issue.record("the password must stay") }
    }
    #expect(Self.read(guest.live) == "first")
  }

  @Test func aDeletedGuestIsNoneFromTheFirstStepOn() throws {
    struct Cut: Error {}
    let vm = scratch.url.appending(path: "vm")
    var made = GuestFolder(root: vm.appending(path: "work"))
    try write("made", to: made.live)
    made.step = { if $0 == "renamed" { throw Cut() } }
    #expect(throws: Cut.self) { try made.delete() }
    #expect(!made.isMade)
    #expect(try FileManager.default.contentsOfDirectory(atPath: vm.path()).count == 1)
    #expect(try GuestFolder.sweep(vm) == ["work"])
    #expect(try FileManager.default.contentsOfDirectory(atPath: vm.path()).isEmpty)
    made.step = nil
    try write("made", to: made.live)
    try made.delete()
    try made.delete()
    #expect(try FileManager.default.contentsOfDirectory(atPath: vm.path()).isEmpty)
  }
}

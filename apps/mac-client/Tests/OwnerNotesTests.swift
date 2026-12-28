import AppKit
import Synchronization
import Testing
import XinuPlatform
import XinuProtocol

@testable import XinuMac

/// Notes with made-up notes in it.
private final class MadeUpNotes: NotesSource {
  struct Note {
    var line: NoteLine
    var folder: String
    var text: String
  }
  static let cloud = NotesAccount(id: "a1", name: "iCloud")
  static let office = NotesAccount(id: "a2", name: "Exchange")

  let notes: [Note]
  let inventory: [NotesAccount]
  let folders: [NotesFolder]
  /// Calls for note metadata or search results, separate from reading a note's body.
  let inspected = Mutex<[String]>([])
  let read = Mutex<[String]>([])
  /// A folder that is deleted between the list and the look into it.
  let lost: String?

  init(
    _ notes: [Note] = MadeUpNotes.some, lost: String? = nil,
    accounts: [NotesAccount] = [MadeUpNotes.cloud, MadeUpNotes.office],
    folders: [NotesFolder]? = nil
  ) {
    (self.notes, self.lost) = (notes, lost)
    inventory = accounts
    self.folders =
      folders ?? [
        NotesFolder(id: "f1", name: "Notes", account: "a1"),
        NotesFolder(id: "f2", name: "House", account: "a1", shared: true),
        NotesFolder(id: "f3", name: "Zuletzt gelöscht", account: "a1"),
        NotesFolder(id: "f4", name: "Work", account: "a2"),
      ]
  }
  static func note(
    _ id: String, in folder: String, _ title: String, _ text: String, day: Double,
    locked: Bool = false
  ) -> Note {
    let changed = Date(timeIntervalSince1970: day * 86_400)
    return Note(
      line: NoteLine(id: id, title: title, changed: changed, isLocked: locked),
      folder: folder, text: text)
  }
  static let some = [
    note("n1", in: "f1", "Packing list", "Packing list\nA tent and a stove.", day: 1),
    note("n2", in: "f2", "Paint", "Paint\nPale green, for the café.", day: 3),
    note("n3", in: "f1", "Tent, private", "canary-locked tent", day: 5, locked: true),
    note("n4", in: "f3", "Old tent", "canary-deleted tent", day: 6),
    note("n5", in: "f4", "Tent for the fair", "A white tent.", day: 2),
  ]

  func accounts() throws -> [NotesAccount] { inventory }
  func folders(of account: String) throws -> [NotesFolder] {
    folders.filter { $0.account == account }
  }
  func lines(in folder: String) throws -> [NoteLine] {
    inspected.withLock { $0.append(folder) }
    if folder == lost { throw NotesFault.gone }
    return notes.filter { $0.folder == folder }.map(\.line)
  }
  /// Says the text of a locked note as well, as nobody has seen what Notes does with one.
  func texts(holding words: String, in folder: String) throws -> [String: String] {
    inspected.withLock { $0.append(folder) }
    let those = notes.filter { $0.folder == folder && $0.text.lowercased().contains(words) }
    return Dictionary(uniqueKeysWithValues: those.map { ($0.line.id, $0.text) })
  }
  func line(of note: String) throws -> (line: NoteLine, folder: String) {
    inspected.withLock { $0.append(note) }
    guard let one = notes.first(where: { $0.line.id == note }) else { throw NotesFault.gone }
    return (one.line, one.folder)
  }
  func text(of note: String) throws -> String {
    read.withLock { $0.append(note) }
    return notes.first { $0.line.id == note }?.text ?? ""
  }
}

@Suite struct NotesDeskTests {
  private let both = [MadeUpNotes.cloud.id, MadeUpNotes.office.id]

  private func ask(_ asked: NotesAsked, of notes: MadeUpNotes = MadeUpNotes()) throws -> NotesAnswer
  {
    try NotesDesk(source: notes).answer(asked)
  }
  private func found(_ asked: NotesAsked) throws -> [String] {
    try ask(asked).notes?.map(\.id) ?? []
  }
  private func day(_ day: Int) -> Millis { day * 86_400_000 }

  @Test func aLookNamesAccountsAndFoldersAndNoNote() throws {
    let said = try ask(NotesAsked(askId: "q", what: .look))
    #expect(said.accounts?.map(\.name) == ["iCloud", "Exchange"])
    #expect(said.folders?.map(\.id) == ["f1", "f2", "f4"], "what was thrown away is no folder")
    #expect(said.folders?[1].shared == true)
    #expect(said.notes == nil && said.text == nil)
  }

  @Test func aFullAccountPageExplicitlySaysWhetherThereIsMore() throws {
    let accounts = (1...20).map { NotesAccount(id: "a\($0)", name: "Account \($0)") }
    let folders = (1...501).map { NotesFolder(id: "f\($0)", name: "Folder \($0)", account: "a1") }
    for count in [500, 501] {
      let notes = MadeUpNotes(accounts: accounts, folders: Array(folders.prefix(count)))
      let answer = try ask(NotesAsked(askId: "q", what: .look), of: notes)
      let data = try JSONEncoder().encode(answer)
      let received = try JSONDecoder().decode(NotesAnswer.self, from: data)
      #expect(received.accounts?.count == 20)
      #expect(received.folders?.count == 500)
      #expect(received.more == (count > 500))
      #expect(notes.inspected.withLock { $0 }.isEmpty)
    }
  }

  @Test func aLookReportsAnAccountBeyondTheLimit() throws {
    let accounts = (1...21).map { NotesAccount(id: "a\($0)", name: "Account \($0 % 20)") }
    let notes = MadeUpNotes(accounts: accounts)
    let first = try ask(NotesAsked(askId: "q", what: .look), of: notes)
    #expect(first.accounts?.count == 20)
    #expect(first.more == true)
    let last = try ask(NotesAsked(askId: "q", what: .look, accounts: ["a21"]), of: notes)
    #expect(last.accounts?.map(\.id) == ["a21"])
    #expect(last.more == nil)
    #expect(notes.inspected.withLock { $0 }.isEmpty)
  }

  @Test func aLookReportsAFolderBeyondTheLimit() throws {
    let folders = (1...501).map {
      NotesFolder(id: "f\($0)", name: "Folder \($0 % 500)", account: "a1")
    }
    let notes = MadeUpNotes(folders: folders)
    let first = try ask(NotesAsked(askId: "q", what: .look), of: notes)
    #expect(first.folders?.count == 500)
    #expect(first.more == true)
    let selected = NotesAsked(askId: "q", what: .look, accounts: ["a1"], folders: ["f501"])
    let last = try ask(selected, of: notes)
    #expect(last.folders?.map(\.id) == ["f501"])
    #expect(last.more == nil)
    #expect(notes.inspected.withLock { $0 }.isEmpty)
  }

  @Test func onlyALookMayOmitTheAccountSelection() throws {
    let notes = MadeUpNotes()
    let selections: [[String]?] = [nil, [], [""], ["a1", " "]]
    for accounts in selections {
      let find = NotesAsked(askId: "q", what: .find, accounts: accounts, text: "tent")
      let get = NotesAsked(askId: "q", what: .get, accounts: accounts, folders: ["f1"], id: "n1")
      for request in [find, get] {
        #expect(throws: NotesFault.failed) { try ask(request, of: notes) }
      }
    }
    #expect(notes.inspected.withLock { $0 }.isEmpty)
    #expect(notes.read.withLock { $0 }.isEmpty)
  }

  @Test func noMatchingFolderLeavesEveryNoteAlone() throws {
    let notes = MadeUpNotes()
    let scopes: [([String], [String]?)] = [(["missing"], nil), (["a1"], []), (["a1"], ["f4"])]
    for (accounts, folders) in scopes {
      let find = NotesAsked(askId: "q", what: .find, accounts: accounts, folders: folders)
      #expect(try ask(find, of: notes).notes == [])
      let get = NotesAsked(askId: "q", what: .get, accounts: accounts, folders: folders, id: "n1")
      #expect(throws: NotesFault.gone) { try ask(get, of: notes) }
    }
    #expect(notes.inspected.withLock { $0 }.isEmpty)
    #expect(notes.read.withLock { $0 }.isEmpty)
  }

  @Test func namesAndTextAreSearchedAndTheNewestComesFirst() throws {
    #expect(
      try found(NotesAsked(askId: "q", what: .find, accounts: both, text: "tent")) == [
        "n3", "n5", "n1",
      ])
    #expect(
      try found(NotesAsked(askId: "q", what: .find, accounts: both)) == ["n3", "n2", "n5", "n1"])
    #expect(try found(NotesAsked(askId: "q", what: .find, accounts: both, text: "canary")) == [])
  }

  @Test func onlyWhatTheOwnerSignedIsLookedInto() throws {
    let inOne = NotesAsked(askId: "q", what: .find, accounts: ["a1"], text: "tent")
    #expect(try found(inOne) == ["n3", "n1"])
    let inFolder = NotesAsked(askId: "q", what: .find, accounts: ["a1"], folders: ["f2"])
    #expect(try found(inFolder) == ["n2"])
    for (id, folders) in [("n1", ["f2"]), ("n5", nil), ("n4", nil), ("n9", nil)] {
      #expect(throws: NotesFault.gone, "\(id)") {
        try ask(NotesAsked(askId: "q", what: .get, accounts: ["a1"], folders: folders, id: id))
      }
    }
  }

  @Test func aFolderAndDaysNarrowIt() throws {
    #expect(
      try found(NotesAsked(askId: "q", what: .find, accounts: ["a1"], within: "house")) == ["n2"])
    #expect(
      try found(NotesAsked(askId: "q", what: .find, accounts: ["a1"], within: "f2")) == ["n2"])
    #expect(throws: NotesFault.gone) {
      try ask(NotesAsked(askId: "q", what: .find, accounts: ["a1"], within: "Garden"))
    }
    let days = NotesAsked(askId: "q", what: .find, accounts: both, since: day(2), until: day(3))
    #expect(try found(days) == ["n2", "n5"])
  }

  @Test func ofALockedNoteOnlyTheTitleIsSaid() throws {
    let notes = MadeUpNotes()
    let search = try ask(
      NotesAsked(askId: "q", what: .find, accounts: both, text: "tent"), of: notes)
    let locked = try #require(search.notes?.first)
    #expect(locked.locked == true && locked.title == "Tent, private" && locked.excerpt == nil)
    let one = try ask(NotesAsked(askId: "q", what: .get, accounts: ["a1"], id: "n3"), of: notes)
    #expect(one.notes?.first?.locked == true && one.text == nil)
    #expect(notes.read.withLock { $0 } == [], "its text is not even asked for")
    let said = try JSONEncoder().encode([search, one])
    #expect(!String(decoding: said, as: UTF8.self).contains("canary"))
  }

  @Test func oneNoteComesWithItsTextAndALongOneIsCut() throws {
    let one = try ask(NotesAsked(askId: "q", what: .get, accounts: ["a1"], id: "n1"))
    #expect(one.text == "Packing list\nA tent and a stove." && one.cut == nil)
    #expect(one.notes?.first?.folderName == "Notes")
    let long = MadeUpNotes([
      MadeUpNotes.note("n1", in: "f1", "Long", String(repeating: "👩‍🚀", count: 30_000), day: 1)
    ])
    let cut = try ask(NotesAsked(askId: "q", what: .get, accounts: ["a1"], id: "n1"), of: long)
    #expect(cut.cut == true)
    #expect((cut.text ?? "").utf16.count <= 100_000)
    #expect(cut.text?.last == "👩‍🚀", "no character is cut in two")
  }

  @Test func theListEndsAndSaysSo() throws {
    let many = MadeUpNotes(
      (1...70).map { MadeUpNotes.note("n\($0)", in: "f1", "Note", "", day: Double($0)) })
    let all = try ask(NotesAsked(askId: "q", what: .find, accounts: ["a1"], limit: 500), of: many)
    #expect(all.notes?.count == 50 && all.more == true)
    let three = try ask(NotesAsked(askId: "q", what: .find, accounts: ["a1"], limit: 3), of: many)
    #expect(three.notes?.map(\.id) == ["n70", "n69", "n68"])
  }

  @Test func aFolderThatGoesMeanwhileEndsNothing() throws {
    let said = try ask(
      NotesAsked(askId: "q", what: .find, accounts: both), of: MadeUpNotes(lost: "f1"))
    #expect(said.notes?.map(\.id) == ["n2", "n5"])
  }

  @Test func anExcerptStandsAroundTheWords() {
    let far = String(repeating: "before ", count: 60) + "the Café\n\nis " + "after ".repeated(200)
    let excerpt = far.excerpt(around: "cafe")
    #expect(excerpt.contains("the Café is after"))
    #expect(excerpt.hasPrefix("…") && excerpt.hasSuffix("…") && excerpt.utf16.count <= 500)
    #expect("A tent.".excerpt(around: "tent") == "A tent.")
  }
}

extension String {
  fileprivate func repeated(_ times: Int) -> String { String(repeating: self, count: times) }
}

/// Notes and macOS, as they answer this app.
private final class PretendApp: NotesApp {
  struct State {
    var starts = true
    /// What macOS says, one after the other. The last one stays.
    var says: [OSStatus] = [noErr]
    var questions = 0
    var opened = 0
    var answered = 0
    /// The owner is still looking at the question.
    var holds: [CheckedContinuation<OSStatus, Never>] = []
  }
  let state = Mutex(State())
  init(_ change: (inout State) -> Void = { _ in }) { state.withLock { change(&$0) } }

  func open() async -> Bool {
    state.withLock {
      $0.opened += 1
      return $0.starts
    }
  }
  func permission(asks: Bool) async -> OSStatus {
    guard asks else {
      return state.withLock { $0.says.count > 1 ? $0.says.removeFirst() : $0.says[0] }
    }
    return await withCheckedContinuation { done in
      state.withLock {
        $0.questions += 1
        $0.holds.append(done)
      }
    }
  }
  func tap(_ status: OSStatus) {
    let holds = state.withLock { now in
      now.says = [status]
      defer { now.holds = [] }
      return now.holds
    }
    for one in holds { one.resume(returning: status) }
  }
  func answer(_ asked: NotesAsked, within: TimeInterval) async throws -> NotesAnswer {
    state.withLock { $0.answered += 1 }
    return NotesAnswer(askId: asked.askId, notes: [])
  }
}

/// Every wait is over at once, and is noted.
private final class NoWait: Clock {
  let now = ContinuousClock.now
  let minimumResolution = Duration.zero
  func sleep(until deadline: ContinuousClock.Instant, tolerance: Duration?) async throws {
    await Task.yield()
  }
}

@Suite(.timeLimit(.minutes(1))) struct MacOwnerNotesTests {
  private let asked = NotesAsked(askId: "q", what: .look)
  private let wouldAsk = OSStatus(errAEEventWouldRequireUserConsent)

  @Test func withPermissionItAnswers() async {
    let app = PretendApp()
    let said = await MacOwnerNotes(app, clock: NoWait()).answer(asked)
    #expect(said.askId == "q" && said.reason == nil)
    #expect(app.state.withLock { $0.questions } == 0)
  }

  @Test func notesIsGivenTimeToStart() async {
    let app = PretendApp { $0.says = [OSStatus(procNotFound), OSStatus(procNotFound), noErr] }
    #expect(await MacOwnerNotes(app, clock: NoWait()).answer(asked).reason == nil)
  }

  @Test(arguments: [
    (OSStatus(errAEEventNotPermitted), NotesAnswer.Reason.refused),
    (OSStatus(procNotFound), .closed), (-1, .failed),
  ]) func eachReasonIsSaidAndNothingIsRead(status: OSStatus, reason: NotesAnswer.Reason) async {
    let app = PretendApp { $0.says = [status] }
    #expect(await MacOwnerNotes(app, clock: NoWait()).answer(asked).reason == reason)
    #expect(app.state.withLock { $0.answered + $0.questions } == 0)
  }

  @Test func notesThatDoesNotStartIsClosed() async {
    let app = PretendApp { $0.starts = false }
    #expect(await MacOwnerNotes(app, clock: NoWait()).answer(asked).reason == .closed)
  }

  /// The question of macOS stands there once, and whoever asks meanwhile hears that it waits.
  @Test func theOwnerIsAskedOnce() async throws {
    let app = PretendApp { $0.says = [self.wouldAsk] }
    let notes = MacOwnerNotes(app, clock: NoWait())
    #expect(await notes.answer(asked).reason == .waiting)
    #expect(await notes.answer(asked).reason == .waiting)
    #expect(app.state.withLock { $0.questions } == 1)
    #expect(app.state.withLock { $0.answered } == 0)
    app.tap(noErr)
    #expect(await notes.answer(asked).reason == nil)
  }
}

/// What this very build may do, as it is signed (R-640).
@Suite struct NotesRightsTests {
  @Test func macOSShowsTheOwnerWhy() {
    let words = Bundle.main.object(forInfoDictionaryKey: "NSAppleEventsUsageDescription") as? String
    #expect(words?.contains("changes nothing in Notes") == true)
  }
}

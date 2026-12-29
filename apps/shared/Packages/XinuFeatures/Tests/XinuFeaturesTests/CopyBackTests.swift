import Foundation
import Testing
import XinuProtocol
import XinuSigning

@testable import XinuCards
@testable import XinuFeatures
@testable import XinuSync

private let newest = "20261224T033000Z-e7-s1200"
private let older = "20261223T033000Z-e7-s1100"

/// The person's own copy goes back to a new bot on the computer of somebody else (R-725).
@MainActor @Suite("put_back") struct CopyBackTests {
  /// The computer, as far as the page sees it.
  @MainActor private final class Computer {
    var state = RestoreStaging.State.none
    var set: String?
    var fingerprint: String?
    var reason: String?
    /// What opens the copy is there.
    var hasKey = false
    /// This device was not confirmed yet, so its key only waits.
    var keyWaits = false
    /// What the copy names, with its size, and how much of each is there.
    var files: [(name: String, size: Int)] = []
    var mayLack: Set<String> = []
    var held: [String: Int] = [:]
    var there: Set<String> = []
    var lost = 0
    var signed: [OwnerRestore] = []
    var handed: [String] = []
    var parts: [String] = []
    /// What the next parts meet with, in their order.
    var faults: [any Error] = []
    var isAnother = false

    var staging: RestoreStaging {
      let missing = files.filter { !there.contains($0.name) }
      let needed = missing.filter { !mayLack.contains($0.name) }
      let isOpen = state == .open && reason == nil
      // Without the key it knows of no other file than the first.
      guard !isOpen || hasKey else {
        let isThere = there.contains("format.json")
        return RestoreStaging(
          state: .open, set: set, fingerprint: fingerprint, needsKey: true,
          wanted: isThere ? [] : [RestoreFile(name: "format.json", held: 0)],
          left: isThere ? 0 : 1, leftBytes: 0, lost: 0)
      }
      return RestoreStaging(
        state: isOpen && needed.isEmpty ? .whole : state, set: set, fingerprint: fingerprint,
        wanted: isOpen
          ? missing.map {
            RestoreFile(
              name: $0.name, held: held[$0.name] ?? 0, size: $0.size,
              mayLack: mayLack.contains($0.name) ? true : nil)
          } : [],
        left: isOpen ? needed.count : 0,
        leftBytes: isOpen ? needed.reduce(0) { $0 + $1.size - (held[$1.name] ?? 0) } : 0,
        lost: lost, manifestSha256: sha256Hex(Data(repeating: 7, count: 40)),
        missingSha256: sha256Hex(
          lost == 0
            ? ""
            : [String(repeating: "a", count: 64), String(repeating: "b", count: 64)].joined(
              separator: "\n")), reason: reason)
    }
    func take(_ name: String, _ range: Range<Int>, _ size: Int) throws -> RestorePart {
      parts.append("\(name) \(range.lowerBound)-\(range.upperBound)/\(size)")
      if !faults.isEmpty { throw faults.removeFirst() }
      #expect(range.lowerBound == held[name] ?? 0)
      held[name] = range.upperBound
      if range.upperBound == size { there.insert(name) }
      return RestorePart(held: range.upperBound, whole: range.upperBound == size)
    }
    /// The owner says yes on the sheet.
    func signs() throws {
      let last = try #require(signed.last)
      (set, fingerprint) = (last.set, last.fingerprint)
      state = last.step == .open ? .open : .placing
    }
  }

  private struct Now: Clock {
    typealias Duration = Swift.Duration
    var now: ContinuousClock.Instant { ContinuousClock.now }
    var minimumResolution: Swift.Duration { .zero }
    func sleep(until deadline: ContinuousClock.Instant, tolerance: Swift.Duration?) async throws {
      try Task.checkCancellation()
      await Task.yield()
    }
  }

  /// The folder that somebody took along, gone after the test.
  private final class Folder {
    let place: URL
    init(_ key: RecoveryKey, _ files: [String: Int], v: Int = 1) throws {
      place = FileManager.default.temporaryDirectory.appending(
        path: "xinu-back-\(UUID().uuidString)")
      let format = Data(#"{"v":\#(v),"fingerprint":"\#(try key.derive().fingerprint)"}"#.utf8)
      try write("format.json", format)
      for (name, size) in files { try write(name, Data(repeating: 7, count: size)) }
    }
    deinit { try? FileManager.default.removeItem(at: place) }
    private func write(_ name: String, _ data: Data) throws {
      let file = place.appending(path: CopyModel.folder).appending(path: name)
      try FileManager.default.createDirectory(
        at: file.deletingLastPathComponent(), withIntermediateDirectories: true)
      try data.write(to: file)
    }
  }

  private let computer = Computer()
  private let key = RecoveryKey.make()
  private var manifest: String { "sets/\(newest)/manifest.age" }
  private var database: String { "sets/\(newest)/db.age" }

  private func folder(v: Int = 1) throws -> Folder {
    try Folder(
      key, [manifest: 40, database: 3000, "sets/\(older)/manifest.age": 9], v: v)
  }
  /// The one file that is not sealed goes first.
  private func format(in folder: Folder) throws -> String {
    let file = folder.place.appending(path: CopyModel.folder).appending(path: "format.json")
    let size = try Data(contentsOf: file).count
    return "format.json 0-\(size)/\(size)"
  }
  private func model() -> CopyBackModel {
    let computer = computer
    return CopyBackModel(
      .init(
        state: {
          if computer.isAnother { throw DaemonError.notVerified }
          return computer.staging
        },
        keep: {
          #expect(computer.there.contains("format.json"), "it has to know the format first")
          computer.handed.append($0.fingerprint)
          computer.hasKey = !computer.keyWaits
          return !computer.keyWaits
        }, bring: { name, range, size, _ in try computer.take(name, range, size) },
        close: { (computer.state, computer.set, computer.fingerprint) = (.none, nil, nil) },
        sign: { computer.signed.append($0) }, isAnother: { computer.isAnother }), clock: Now())
  }
  private func until(_ what: String, _ isSo: () -> Bool) async {
    for _ in 0..<20_000 where !isSo() { await Task.yield() }
    #expect(isSo(), "\(what)")
  }

  @Test("the newest copy is found, signed for, sent in parts and signed for once more")
  func allOfTheWay() async throws {
    let print = try key.derive().fingerprint
    computer.files = [(manifest, 40), (database, 3000), ("claim.age", 5)]
    computer.mayLack = ["claim.age"]
    computer.lost = 2
    let (model, folder) = (model(), try folder())
    await model.look()
    #expect(model.step == .folder)
    await model.pick(folder.place)
    #expect(model.step == .key(try #require(CopySet(newest))))
    #expect(!model.mayGoOn)

    model.typed = RecoveryKey.make().text
    await model.goOn()
    #expect(model.problem?.contains("not the one of this copy") == true)
    #expect(computer.signed.isEmpty)
    model.typed = key.text.lowercased()
    await model.goOn()
    #expect(computer.signed.map(\.step) == [.open])
    #expect(computer.signed.last?.set == newest && computer.signed.last?.fingerprint == print)
    #expect(model.typed.isEmpty && computer.handed.isEmpty)

    // The sheet was closed. Nobody types the key twice.
    await model.look()
    #expect(model.mayGoOn)
    await model.goOn()
    try computer.signs()
    await model.look()
    await until("all is there") { model.step == .ready(lost: 2) }
    #expect(computer.handed == [print], "what follows from the key, and once")
    #expect(
      computer.parts == [
        try format(in: folder), "\(manifest) 0-40/40", "\(database) 0-3000/3000",
      ])

    await model.place()
    let word = try #require(computer.signed.last)
    #expect(word.step == .place && word.without == 2 && word.fingerprint == print)
    #expect(word.manifestSha256 == sha256Hex(Data(repeating: 7, count: 40)))
    #expect(word.missingSha256 == computer.staging.missingSha256)
    try computer.signs()
    await model.look()
    #expect(model.step == .placing)
    computer.isAnother = true
    await until("nobody knows") { model.step == .unsure }
    let words = CopyBackWords.head(model.step, "Robin", now: .now)
    #expect(words.title == "Not known yet, looking again")
    #expect(!words.line.contains("is in place."))
    model.leave()
  }

  @Test func anotherManifestWithTheSameNameIsNotSigned() async throws {
    (computer.state, computer.set, computer.hasKey) = (.open, newest, true)
    computer.fingerprint = try key.derive().fingerprint
    computer.files = [(database, 3000)]
    let (model, folder) = (model(), try folder())
    await model.look()
    await model.pick(folder.place)
    await until("all is there") { model.step == .ready(lost: 0) }
    let path = folder.place.appending(path: CopyModel.folder).appending(path: manifest)
    try Data(repeating: 8, count: 40).write(to: path)
    await model.place()
    #expect(computer.signed.isEmpty && model.problem != nil)
  }

  @Test("a computer that knows this device again has gone back, and says why")
  func aStrangerIsNoProof() async throws {
    (computer.state, computer.set, computer.hasKey) = (.open, newest, true)
    computer.fingerprint = try key.derive().fingerprint
    let model = model()
    await model.look()
    #expect(model.step == .ready(lost: 0))
    computer.isAnother = true
    model.lineChanged()
    #expect(model.step == .ready(lost: 0), "nobody has asked for the copy to be put in place")

    await model.place()
    model.lineChanged()
    #expect(model.step == .unsure)
    (computer.isAnother, computer.reason) = (false, "set_damaged")
    await until("it is known again") { model.step == .looking }
    #expect(model.problem == CopyBackModel.words("set_damaged"))
  }

  @Test("a copy of a newer version is told before anything is signed or sent", arguments: [2, 9])
  func aNewerFormat(v: Int) async throws {
    let (model, copy) = (model(), try folder(v: v))
    await model.look()
    await model.pick(copy.place)
    #expect(model.step == .folder && computer.signed.isEmpty && computer.parts.isEmpty)
    #expect(
      model.problem?.hasPrefix("This copy comes from a newer version. Update first") == true)
    #expect(CopyBackModel.words("schema_newer") == model.problem)
  }

  @Test("a copy whose first file cannot be read, or is that of another key, goes nowhere")
  func anUnreadableFormat() async throws {
    let folder = try folder()
    let file = folder.place.appending(path: CopyModel.folder).appending(path: "format.json")
    try Data("{".utf8).write(to: file)
    let model = model()
    await model.look()
    await model.pick(folder.place)
    #expect(model.step == .folder)
    #expect(model.problem == CopyBackModel.words(CopyBackModel.Trouble.damaged("format.json")))
    try FileManager.default.removeItem(at: file)
    await model.pick(folder.place)
    #expect(model.problem == "A file of the copy is missing in this folder.")

    (computer.state, computer.set, computer.fingerprint) = (.open, newest, "0123456789abcdef")
    let next = self.model()
    await next.look()
    let other = try self.folder()
    await next.pick(other.place)
    #expect(next.step == .folder && next.problem != nil && computer.parts.isEmpty)
  }

  @Test("the key of a device that nobody has confirmed only waits, and that is said")
  func aKeyThatWaits() async throws {
    (computer.state, computer.set, computer.keyWaits) = (.open, newest, true)
    computer.fingerprint = try key.derive().fingerprint
    let (model, folder) = (model(), try folder())
    await model.look()
    await model.pick(folder.place)
    let set = try #require(CopySet(newest))
    await until("it asks for the key") { model.step == .key(set) }
    #expect(computer.parts == [try format(in: folder)])
    model.typed = key.text
    await model.goOn()
    await until("it says so") { model.problem != nil }
    #expect(model.problem == CopyBackModel.words("key_waits") && computer.handed.count == 1)
  }

  @Test("a cut goes on after what is held, and a page that comes later asks for no key")
  func itGoesOn() async throws {
    (computer.state, computer.set) = (.open, newest)
    computer.fingerprint = try key.derive().fingerprint
    computer.hasKey = true
    computer.files = [(database, 3000)]
    computer.held[database] = 1000
    computer.faults = [
      TransportError.hostSilent,
      DaemonError.refused(
        ErrorBody(
          code: .conflict, message: "", retryable: true, details: ["reason": .string("busy")])),
    ]
    let (model, folder) = (model(), try folder())
    await model.look()
    #expect(model.step == .folder && model.isUnderWay)
    await model.pick(folder.place)
    await until("all is there") { model.step == .ready(lost: 0) }
    #expect(computer.parts == Array(repeating: "\(database) 1000-3000/3000", count: 3))
    #expect(computer.handed.isEmpty && computer.signed.isEmpty)

    // It came back from there, with the reason.
    await model.place()
    try computer.signs()
    await model.look()
    (computer.state, computer.reason) = (.open, "set_damaged")
    await until("it says why") { model.problem?.contains("damaged") == true }
    await model.close()
    #expect(model.step == .folder && !model.isUnderWay && computer.state == .none)
  }

  @Test("a file that arrives damaged is sent once more, and then it is the copy")
  func aDamagedFile() async throws {
    (computer.state, computer.set, computer.hasKey) = (.open, newest, true)
    computer.fingerprint = try key.derive().fingerprint
    computer.files = [(database, 3000)]
    let fault = DaemonError.refused(
      ErrorBody(
        code: .toolFailed, message: "", retryable: false,
        details: ["reason": .string("not_as_sent")]))
    computer.faults = [fault, fault]
    let (model, folder) = (model(), try folder())
    await model.look()
    await model.pick(folder.place)
    await until("it stops") { model.problem != nil }
    #expect(computer.parts.count == 2 && model.step == .looking)
    #expect(model.problem == CopyBackModel.words(CopyBackModel.Trouble.damaged(database)))
    await model.look()
    await until("tried again") { model.step == .ready(lost: 0) }
  }

  @Test(arguments: ["not_configured", "no_room", "place_other_key", "destination_missing"])
  func whatOnlyTheOtherOneCanMendIsSaid(reason: String) throws {
    let words = CopyBackModel.words(CopyBackModel.Trouble.reason(reason))
    #expect(words.contains("the one who runs") || words.contains("The one who runs"))
    #expect(!words.contains("_") && !words.contains("your Mac"))
  }

  @Test func whatIsMissingOrAnotherIsSaid() async throws {
    let folder = try folder()
    #expect(throws: CopyBackModel.Trouble.noCopy) {
      try CopyBackModel.copy(in: folder.place.appending(path: "nothing"), named: nil)
    }
    let inside = folder.place.appending(path: CopyModel.folder)
    #expect(try CopyBackModel.copy(in: inside, named: older).set.name == older)
    #expect(throws: CopyBackModel.Trouble.self) {
      try CopyBackModel.copy(in: folder.place, named: "20250101T000000Z-e1-s1")
    }
    // In use already: nothing is asked for.
    computer.reason = "data_present"
    let model = model()
    await model.look()
    #expect(model.step == .used)

    (computer.state, computer.set, computer.hasKey) = (.open, newest, true)
    (computer.reason, computer.fingerprint) = (nil, try key.derive().fingerprint)
    computer.files = [("blobs/a.age", 10)]
    let next = self.model()
    await next.look()
    await next.pick(folder.place)
    await until("it says what is missing") { next.problem != nil }
    #expect(next.problem == "A file of the copy is missing in this folder.")
  }

  @Test("the sheet says what the second signature does, and where each one goes")
  func theSheets() throws {
    let body = { (step: OwnerRestore.Step, without: Int) in
      OwnerBody.restore(
        OwnerRestore(
          expiresAt: 0, epoch: 0, deviceId: "", nonce: "", step: step, set: newest, fingerprint: "",
          without: without))
    }
    #expect(try Workspace.route(of: body(.open, 0)).path == "POST /restore/staging")
    #expect(try Workspace.route(of: body(.place, 0)).path == "POST /restore/staging/place")
    #expect(OwnerWords.title(body(.open, 0)) != OwnerWords.title(body(.place, 0)))
    #expect(OwnerWords.fields(body(.place, 2)).map(\.name) == ["Your copy", "Files it lacks"])
    #expect(OwnerWords.fields(body(.open, 0)).map(\.name) == ["Your copy"])
    #expect(OwnerWords.warning(body(.place, 0), now: .now)?.contains("recovery key") == true)
    #expect(!OwnerWords.isForGood(body(.place, 0)))
  }

  @Test func theNewestIsNotTheOneWithTheLatestClock() throws {
    let sets = try [
      "20261224T033000Z-e7-s1200", "20261225T033000Z-e6-s9000", "20261220T033000Z-e7-s1300",
    ].map { try #require(CopySet($0)) }
    #expect(sets.max()?.name == "20261220T033000Z-e7-s1300")
    let later = try #require(CopySet("20261225T033000Z-e7-s1200"))
    #expect(sets[0] < later)
    #expect(CopySet("a-set") == nil)
  }
}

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
    var hasKey = false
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
        lost: lost, reason: reason)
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
    init(_ key: RecoveryKey, _ files: [String: Int]) throws {
      place = FileManager.default.temporaryDirectory.appending(
        path: "xinu-back-\(UUID().uuidString)")
      let format = Data(#"{"v":1,"fingerprint":"\#(try key.derive().fingerprint)"}"#.utf8)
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

  private func folder(_ more: [String: Int] = [:]) throws -> Folder {
    try Folder(
      key,
      [manifest: 40, database: 3000, "sets/\(older)/manifest.age": 9].merging(more) { $1 })
  }
  private func model() -> CopyBackModel {
    let computer = computer
    return CopyBackModel(
      .init(
        state: { computer.staging }, hasKey: { computer.hasKey },
        keep: {
          computer.handed.append($0.fingerprint)
          computer.hasKey = true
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
    #expect(computer.parts == ["\(manifest) 0-40/40", "\(database) 0-3000/3000"])

    await model.place()
    let word = try #require(computer.signed.last)
    #expect(word.step == .place && word.without == 2 && word.fingerprint == print)
    try computer.signs()
    await model.look()
    #expect(model.step == .placing)
    computer.isAnother = true
    await until("it is another bot") { model.step == .over }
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

  @Test(arguments: ["not_configured", "no_room", "other_key", "destination_missing"])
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
    #expect(CopySet("a-set") == nil)
  }
}

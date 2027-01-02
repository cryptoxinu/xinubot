import CryptoKit
import Darwin
import Foundation
import HelperCore
import HelperTestSupport
import LinkCore
import MacCore
import Synchronization
import Testing
import XinuProtocol

@testable import DaemonHost

/// The daemon as far as the pictures go. Each answer is that of the test.
private final class PictureTaker: DaemonCalling {
  let frames = Mutex<[MacFrame]>([])
  let answer = Mutex<Result<Bool, HelperFailure>>(.success(true))
  /// With one no picture is answered before it is set.
  let holds = Mutex<Once<Bool>?>(nil)

  func ask(_ method: HelperMethod, _ params: JSONValue) async throws -> JSONValue {
    try HelperSchema.shared.check(method, from: "helper", params: params)
    let frame = try fromJSON(MacFrame.self, params)
    frames.withLock { $0.append(frame) }
    if let held = holds.withLock({ $0 }) { _ = await held.wait() }
    return try jsonValue(MacFrameAnswer(wanted: try answer.withLock { $0 }.get()))
  }
}

/// A keeper whose `xinu-vm` is the test: `says` answers what it is asked, and nil is silence.
private struct DeskBench {
  typealias Says = @Sendable (DeskAsk) -> DeskAnswer?
  let b: MachineBench
  let daemon = PictureTaker()
  let orders = Shared()

  final class Shared: Sendable {
    let all = Mutex<[Order]>([])
    var asks: [DeskAsk] {
      all.withLock { $0.compactMap { if case .desk(_, _, let ask) = $0 { ask } else { nil } } }
    }
    func has(_ order: Order) -> Bool { all.withLock { $0.contains(order) } }
  }

  init(_ says: @escaping Says) async throws {
    b = try MachineBench(meets: false)
    b.keeper.met(daemon)
    try await b.start()
    for folder in [HandFile.folder, HandFile.workFolder] {
      try FileManager.default.createDirectory(
        at: b.scratch.url.appending(path: folder), withIntermediateDirectories: true)
    }
    let (far, orders) = (b.launcher.last.far, orders)
    Task {
      for await line in far.lines {
        guard let order = try? JSONDecoder().decode(Order.self, from: line) else { continue }
        orders.all.withLock { $0.append(order) }
        guard case .desk(let attempt, let number, let ask) = order, let answer = says(ask) else {
          continue
        }
        let report = Report.answered(attempt: attempt, number: number, answer: answer)
        if let line = try? JSONEncoder().encode(report) { far.send(line) }
      }
    }
  }

  func call(_ method: HelperMethod, _ params: some Encodable & Sendable) async throws -> JSONValue {
    let given = try jsonValue(params)
    try HelperSchema.shared.check(method, from: "daemon", params: given)
    let answer = try await b.keeper.handle(method, given)
    try HelperSchema.shared.check(method, result: answer)
    return answer
  }
  func show(_ picture: ScreenPicture) throws {
    let report = Report.picture(attempt: 1, picture: picture)
    b.launcher.last.far.send(try JSONEncoder().encode(report))
  }
  func look(_ number: Int) async throws {
    let want = VmLook(attempt: 1, look: number, small: false, maxEdge: 1280, fps: 15, kbps: 900)
    _ = try await call(.vmSubscribe, want)
  }
  func file(_ hand: String) -> URL { b.scratch.url.appending(path: "\(HandFile.folder)/\(hand)") }
}

private func digest(_ data: Data) -> String {
  SHA256.hash(data: data).map { String(format: "%02x", $0) }.joined()
}

@Suite("mac.desk", .timeLimit(.minutes(1))) struct MachineDeskTests {
  private let hand = "00000000-0000-4000-8000-000000000001"

  @Test("each call of the view is one ask of xinu-vm, and its answer comes back")
  func calls() async throws {
    let d = try await DeskBench { _ in .done }
    let look = VmLook(attempt: 1, look: 3, small: false, maxEdge: 1280, fps: 15, kbps: 900)
    let want = ScreenLook(number: 3, maxEdge: 1280, fps: 15, kbps: 900)
    let id = VmLookId(attempt: 1, look: 3)
    _ = try await d.call(.vmSubscribe, look)
    _ = try await d.call(.vmWant, look)
    _ = try await d.call(.vmKeyframe, id)
    _ = try await d.call(.vmClose, id)
    _ = try await d.call(.vmFreeze, VmFreezeParams(attempt: 1, gen: 4, frozen: true))
    for event in [
      InputEvent.pointer(InputPointer(phase: .down, x: 1, y: 2, button: .right)),
      .pointer(InputPointer(phase: .move, x: 1, y: 2)),
      .scroll(InputScroll(x: 1, y: 2, dx: 3, dy: 4)), .key(InputKey(code: "Enter", down: true)),
      .text(InputText(text: "a\nb")),
    ] { _ = try await d.call(.vmInput, VmInputParams(attempt: 1, event: event)) }
    _ = try await d.call(.vmReleaseAll, VmAttempt(attempt: 1))
    _ = try await d.call(.vmCloseOwnerItems, VmAttempt(attempt: 1))
    #expect(
      d.orders.asks == [
        .show(want), .show(want), .again(look: 3), .hide(look: 3),
        .freeze(gen: 4, isFrozen: true),
        .touch(.pointer(phase: .down, x: 1, y: 2, button: .right)),
        .touch(.pointer(phase: .move, x: 1, y: 2, button: .left)),
        .touch(.scroll(x: 1, y: 2, dx: 3, dy: 4)), .touch(.key(code: "Enter", isDown: true)),
        .touch(.text("a\nb")), .releaseAll, .inside(.closeOwnerItems),
      ])
  }

  @Test("a picture goes to the daemon, and the next one waits for its answer")
  func pictures() async throws {
    let d = try await DeskBench { _ in .done }
    let jpeg = Data([0xff, 0xd8, 0xff, 1])
    for number in [2, 5, 6] { try await d.look(number) }
    try d.show(ScreenPicture(look: 2, data: jpeg, app: "Notes", isSecret: false, x: 3, y: 4))
    await until { d.orders.has(.shown(attempt: 1, look: 2)) }
    #expect(
      d.daemon.frames.withLock { $0 } == [
        MacFrame(
          attempt: 1, look: 2, data: jpeg.base64EncodedString(), app: "Notes", secure: false,
          cursor: ComputerCursor(x: 3, y: 4))
      ])
    // Lost on its way: the screen may stand still from now on, so it is asked for once more.
    d.daemon.answer.withLock { $0 = .failure(HelperFailure(.outcomeUnknown, "")) }
    try d.show(ScreenPicture(look: 5, data: jpeg))
    await until { d.orders.asks.contains(.again(look: 5)) }
    #expect(d.orders.has(.shown(attempt: 1, look: 5)))
    #expect(d.daemon.frames.withLock { $0.last?.secure } == .some(nil), "nobody could say")
    d.daemon.answer.withLock { $0 = .success(false) }
    try d.show(ScreenPicture(look: 6, data: jpeg))
    d.daemon.answer.withLock { $0 = .success(false) }
    await until { d.orders.asks.contains(.hide(look: 6)) }
    #expect(!d.orders.has(.shown(attempt: 1, look: 6)))
  }

  @Test(
    "of what nobody asked for nothing goes to the daemon, and of each capture one picture at a time"
  )
  func flood() async throws {
    let d = try await DeskBench {
      if case .show(let want) = $0, want.number == 9 { .refused(.unsupported) } else { .done }
    }
    let jpeg = Data([0xff, 0xd8, 0xff, 1])
    let open = Once<Bool>()
    d.daemon.holds.withLock { $0 = open }
    try await d.look(1)
    try await d.look(2)
    await #expect(throws: HelperFailure.self) { try await d.look(9) }
    for number in [7, 9] + Array(repeating: 1, count: 200) {
      try d.show(ScreenPicture(look: number, data: jpeg))
    }
    // Whatever came before this one has been judged once it is there.
    try d.show(ScreenPicture(look: 2, data: jpeg))
    await until { d.daemon.frames.withLock { $0.contains { $0.look == 2 } } }
    #expect(d.daemon.frames.withLock { $0.map(\.look).sorted() } == [1, 2])
    d.daemon.holds.withLock { $0 = nil }
    open.set(true)
    await until { d.orders.has(.shown(attempt: 1, look: 1)) }
    try d.show(ScreenPicture(look: 1, data: jpeg))
    await until { d.daemon.frames.withLock { $0.count == 3 } }

    // One that was closed gets none any more, and neither does one of before a rest.
    _ = try await d.call(.vmClose, VmLookId(attempt: 1, look: 1))
    try d.show(ScreenPicture(look: 1, data: jpeg))
    try d.b.say(.ready, isResting: true)
    try await eventually { try await d.b.status().resting == true }
    try d.show(ScreenPicture(look: 2, data: jpeg))
    try d.b.say(.ready)
    try await eventually { try await d.b.status().resting != true }
    try await d.look(3)
    try d.show(ScreenPicture(look: 3, data: jpeg))
    await until { d.daemon.frames.withLock { $0.contains { $0.look == 3 } } }
    #expect(d.daemon.frames.withLock { $0.count } == 4)
  }

  @Test("the daemon hears how a file ended before it stops waiting") func patience() {
    // Its call for a file ends after five minutes, and the last piece may take as long as each answer.
    let last = MachineKeeper.filePatience + Int(MachineKeeper.deskPatience * 1000)
    #expect(last < 5 * 60 * 1000)
  }

  @Test("what only a program inside could say is unsupported, and at a hand-back nobody can say")
  func withoutTheHelper() async throws {
    let d = try await DeskBench {
      if case .show = $0 { .done } else { .refused(.unsupported) }
    }
    let one = VmAttempt(attempt: 1)
    for method in [HelperMethod.vmNote, .vmFileList, .vmCloseOwnerItems] {
      #expect(await code { _ = try await d.call(method, one) } == .unsupported, "\(method)")
    }
    let left = try fromJSON(VmLeft.self, try await d.call(.vmLookCheck, one))
    #expect(left == VmLeft())
    let get = VmFileGetParams(attempt: 1, name: "a.pdf", hand: hand, most: 10)
    #expect(await code { _ = try await d.call(.vmFileGet, get) } == .unsupported)
    #expect(!FileManager.default.fileExists(atPath: d.file(hand).path))
  }

  @Test("what the guest says of itself comes back as it is")
  func fromInside() async throws {
    let d = try await DeskBench {
      switch $0 {
      case .inside(.left): .says(.left(isSecret: true, hasOwnerApps: false))
      case .inside(.note): .says(.apps(before: ["Finder"], after: ["Notes"]))
      case .inside(.files):
        .says(
          .files([
            InsideFile(name: "a.pdf", kind: .file, bytes: 3),
            InsideFile(name: "b", kind: .link, bytes: 0),
          ]))
      default: nil
      }
    }
    let one = VmAttempt(attempt: 1)
    #expect(
      try fromJSON(VmLeft.self, try await d.call(.vmLookCheck, one))
        == VmLeft(secure: true, ownerApps: false))
    #expect(
      try fromJSON(VmApps.self, try await d.call(.vmNote, one))
        == VmApps(before: ["Finder"], after: ["Notes"]))
    #expect(
      try fromJSON(VmFiles.self, try await d.call(.vmFileList, one)).entries == [
        VmFileEntry(name: "a.pdf", kind: .file, bytes: 3),
        VmFileEntry(name: "b", kind: .link, bytes: 0),
      ])
  }

  @Test("a file that comes out is counted here, whatever the guest says of its size")
  func fileOut() async throws {
    let pieces = Mutex([Data("one ".utf8), Data("two".utf8)])
    let d = try await DeskBench {
      switch $0 {
      case .file(_, .open): return .done
      case .file(_, .next):
        return pieces.withLock { left in
          guard !left.isEmpty else { return .says(.piece(Data(count: 9), isLast: false)) }
          let first = left.removeFirst()
          return .says(.piece(first, isLast: left.isEmpty))
        }
      default: return .done
      }
    }
    let get = VmFileGetParams(attempt: 1, name: "a.txt", hand: hand, most: 7)
    let whole = try fromJSON(VmFileWhole.self, try await d.call(.vmFileGet, get))
    #expect(whole == VmFileWhole(bytes: 7, sha256: digest(Data("one two".utf8))))
    #expect(try Data(contentsOf: d.file(hand)) == Data("one two".utf8))
    let about = try FileManager.default.attributesOfItem(atPath: d.file(hand).path)
    #expect(about[.posixPermissions] as? Int == 0o600)
    // The name on the way is taken, so nothing is written over.
    #expect(await code { _ = try await d.call(.vmFileGet, get) } == .toolFailed)
    #expect(try Data(contentsOf: d.file(hand)) == Data("one two".utf8))
    // From here on it sends for ever.
    let other = "00000000-0000-4000-8000-000000000002"
    let endless = VmFileGetParams(attempt: 1, name: "a.txt", hand: other, most: 20)
    #expect(await code { _ = try await d.call(.vmFileGet, endless) } == .unsupported)
    #expect(!FileManager.default.fileExists(atPath: d.file(other).path))
    await until {
      d.orders.asks.contains { if case .dropFile = $0 { true } else { false } }
    }
  }

  @Test("a hand names no other place")
  func hands() throws {
    let scratch = try Scratch()
    try scratch.write("run/secret", "x")
    try scratch.write("run/mac-files/real", "x")
    let link = scratch.url.appending(path: "run/mac-files/\(hand)")
    for bad in ["../secret", "real", "", hand.uppercased() + "A"] {
      #expect(throws: HelperFailure.self) { try HandFile(of: bad, in: scratch.url) }
      #expect(throws: HelperFailure.self) { try HandFile(new: bad, in: scratch.url) }
    }
    try FileManager.default.createSymbolicLink(
      at: link, withDestinationURL: scratch.url.appending(path: "run/secret"))
    #expect(throws: HelperFailure.self) { try HandFile(of: hand, in: scratch.url) }
    #expect(throws: HelperFailure.self) { try HandFile(new: hand, in: scratch.url) }
  }

  @Test("a file that goes in is the one that was named, and no answer to its end is unknown")
  func fileIn() async throws {
    let taken = Mutex(Data())
    let answersLast = Mutex<DeskAnswer?>(.done)
    let d = try await DeskBench {
      guard case .file(_, .piece(let data, let isLast)) = $0 else { return .done }
      taken.withLock { $0 += data }
      return isLast ? answersLast.withLock { $0 } : .done
    }
    let bytes = Data((0..<(InsideSays.largestPiece + 5)).map { UInt8(truncatingIfNeeded: $0) })
    try bytes.write(to: d.file(hand))
    func put(_ sha256: String, _ count: Int) async -> ErrorCode? {
      await code {
        _ = try await d.call(
          .vmFilePut,
          VmFilePutParams(attempt: 1, name: "b.bin", hand: hand, bytes: count, sha256: sha256))
      }
    }
    #expect(await put(digest(bytes), bytes.count) == nil)
    #expect(taken.withLock { $0 } == bytes)
    // Something else lies there than what the owner's yes was for: its end never goes in.
    let last: @Sendable (DeskAsk) -> Bool = {
      if case .file(_, .piece(_, isLast: true)) = $0 { true } else { false }
    }
    #expect(await put(digest(Data()), bytes.count) == .invalidArgument)
    #expect(await put(digest(bytes), bytes.count - 1) == .invalidArgument)
    #expect(await put(digest(bytes), bytes.count + 1) == .invalidArgument)
    #expect(d.orders.asks.filter(last).count == 1)
    answersLast.withLock { $0 = .refused(.conflict) }
    #expect(await put(digest(bytes), bytes.count) == .conflict, "its name was taken meanwhile")
    answersLast.withLock { $0 = nil }
    async let unknown = put(digest(bytes), bytes.count)
    await until { d.orders.asks.filter(last).count == 3 }
    await until { d.b.clock.waits(MachineKeeper.deskPatience) }
    d.b.clock.advance(MachineKeeper.deskPatience)
    #expect(await unknown == .outcomeUnknown)
  }

  @Test("each call of the work is one ask of the helper of that account, and its answer comes back")
  func work() async throws {
    let project = "dpr_" + String(repeating: "A", count: 26)
    let job = "djb_" + String(repeating: "A", count: 26)
    let piece = Data("words".utf8)
    let d = try await DeskBench {
      switch $0 {
      case .work(.begin): .says(.work(.ready(isClosed: true, jobs: [job])))
      case .work(.look):
        .says(
          .work(
            .seen(
              WorkSeen(
                state: .over, end: .time, exitCode: nil, left: ["sleep"], bytes: 5, piece: piece))))
      case .work(.files): .says(.files([InsideFile(name: "a", kind: .file, bytes: 3)]))
      case .work(.end): .refused(.owner)
      default: .says(.done)
      }
    }
    let begin = VmWorkBeginParams(attempt: 1, jobs: [job], projects: [project])
    #expect(
      try fromJSON(VmWorkReady.self, try await d.call(.vmWorkBegin, begin))
        == VmWorkReady(closed: true, jobs: [job]))
    let start = VmJobStartParams(
      attempt: 1, job: job, project: project, argv: ["codex", "exec"],
      way: .init(username: "egr_1", password: "word"), talks: true, agent: .codex, seconds: 60,
      diskBytes: 1000)
    _ = try await d.call(.vmJobStart, start)
    let look = VmJobLookParams(attempt: 1, job: job, from: 0, most: 100)
    let seen = try fromJSON(VmJobSeen.self, try await d.call(.vmJobLook, look))
    #expect(seen.state == .over && seen.endedBy == .time && seen.left == ["sleep"])
    #expect(seen.data == piece.base64EncodedString() && seen.bytes == 5)
    let say = VmJobSayParams(attempt: 1, job: job, data: piece.base64EncodedString(), last: true)
    _ = try await d.call(.vmJobSay, say)
    let list = VmWorkListParams(attempt: 1, project: project)
    #expect(
      try fromJSON(VmFiles.self, try await d.call(.vmWorkList, list)).entries == [
        VmFileEntry(name: "a", kind: .file, bytes: 3)
      ])
    #expect(
      await code { _ = try await d.call(.vmJobEnd, VmJobParams(attempt: 1, job: job)) }
        == .ownerInControl)
    let order = WorkOrder(
      job: job, project: project, argv: ["codex", "exec"],
      way: ProxyCredential(username: "egr_1", password: "word"), talks: true, agent: "codex",
      seconds: 60, diskBytes: 1000)
    #expect(
      d.orders.asks == [
        .work(.begin(jobs: [job], projects: [project])), .work(.start(order)),
        .work(.look(job: job, from: 0, most: 100)),
        .work(.say(job: job, data: piece, isLast: true)), .work(.files(project: project)),
        .work(.end(job: job)),
      ])
    #expect(!"\(order)".contains("word") && !"\(order)".contains("exec"))
  }

  @Test("files of the work go by a folder and a helper of their own")
  func workFiles() async throws {
    let project = "dpr_" + String(repeating: "A", count: 26)
    let data = Data("one".utf8)
    let d = try await DeskBench {
      switch $0 {
      case .workFile(_, .next): .says(.piece(data, isLast: true))
      case .dropWorkFile: .done
      case .workFile: .says(.done)
      default: .refused(.failed)
      }
    }
    let file = d.b.scratch.url.appending(path: "\(HandFile.workFolder)/\(hand)")
    let get = VmWorkGetParams(attempt: 1, project: project, name: "a", hand: hand, most: 10)
    #expect(
      try fromJSON(VmFileWhole.self, try await d.call(.vmWorkGet, get))
        == VmFileWhole(bytes: 3, sha256: digest(data)))
    #expect(try Data(contentsOf: file) == data)
    let put = VmWorkPutParams(
      attempt: 1, project: project, name: "codex", program: true, hand: hand, bytes: 3,
      sha256: digest(data))
    _ = try await d.call(.vmWorkPut, put)
    let laid = WorkAsk.lay(
      project: project, name: "codex", bytes: 3, sha256: digest(data), isProgram: true)
    #expect(
      d.orders.asks.contains {
        if case .workFile(_, .work(let ask)) = $0 { ask == laid } else { false }
      })
    #expect(!FileManager.default.fileExists(atPath: d.file(hand).path))
  }

  @Test("nobody waits for a guest that is another one, rests, is silent or has gone")
  func noAnswer() async throws {
    let d = try await DeskBench { _ in nil }
    #expect(await code { _ = try await d.call(.vmNote, VmAttempt(attempt: 2)) } == .notFound)
    try d.b.say(.ready, isResting: true)
    try await eventually { try await d.b.status().resting == true }
    #expect(await code { _ = try await d.call(.vmNote, VmAttempt(attempt: 1)) } == .conflict)
    try d.b.say(.ready)
    try await eventually { try await d.b.status().resting != true }
    async let silent = code { _ = try await d.call(.vmNote, VmAttempt(attempt: 1)) }
    await until { d.b.clock.waits(MachineKeeper.deskPatience) }
    d.b.clock.advance(MachineKeeper.deskPatience)
    #expect(await silent == .timeout)
    async let gone = code { _ = try await d.call(.vmNote, VmAttempt(attempt: 1)) }
    await until { d.b.clock.waits(MachineKeeper.deskPatience) }
    d.b.launcher.last.end(DaemonExit(code: 1))
    #expect(await gone == .toolFailed)
    #expect(await code { _ = try await d.call(.vmNote, VmAttempt(attempt: 1)) } == .notFound)
  }
}

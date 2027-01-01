import CoreGraphics
import DaemonHost
import Foundation
import GuestCore
import HelperCore
import HelperTestSupport
import LentMac
import MacCore
import Synchronization
import Testing
import XinuProtocol
import XinuSync

@testable import XinuHost

private let notes = InsideProgram(id: "dev.example.notes", name: "Lake Notes", isRunning: true)

private struct OneProgram: DeskSystem, LentPlaces {
  func front() -> String? { notes.id }
  func isSecret() -> Bool { false }
  func running() -> [GuestCore.RunningProgram] { [] }
  func quit(_ programs: [GuestCore.RunningProgram]) -> Bool { true }
  func canType() -> Bool { true }
  func type(_ letter: Character) {}
  func sight() throws(DeskFault) -> InsideSight {
    InsideSight(number: 1, app: notes, window: "Month", elements: [], isCut: false)
  }
  func confirmation(sight: Int, ref: Int?) throws(DeskFault) -> InsideSight {
    guard sight == 1, ref == nil else { throw .conflict }
    return try self.sight()
  }
  func aim(sight: Int, ref: Int) throws(DeskFault) -> InsideAim { throw .conflict }
  func under(x: Double, y: Double) throws(DeskFault) -> InsideAim {
    InsideAim(element: nil, app: notes.name, window: "Month")
  }
  func programs() -> [InsideProgram] { [notes] }
  func launch(_ id: String) throws(DeskFault) {}
  func owner(x: Double, y: Double) -> String? { notes.id }
  func focus() -> String? { nil }
}
@MainActor private final class Played: LentScreen, LentInput, LentWork.Sign {
  var maySee = true
  let size = ScreenSize(width: 1440, height: 900)
  let isLocked = false
  var isTouched = false
  private(set) var steps = 0
  private(set) var shown: [Loan] = []
  private(set) var isShown = false
  private var touched: (@MainActor () -> Void)?

  func draw(_ sees: Loan.Sees, never: NeverLent, longest: Int) async -> CGImage? { nil }
  func begin(locked: @escaping @MainActor () -> Void) {}
  func begin(touched: @escaping @MainActor () -> Void) -> Bool {
    self.touched = touched
    return true
  }
  func letGoOn() { isTouched = false }
  func take(_ step: ScreenStep) { steps += 1 }
  func type(_ letter: Character) { steps += 1 }
  func end() {}
  func show(_ loan: Loan, of work: LentWork) {
    shown.append(loan)
    isShown = true
  }
  func hide() { isShown = false }
  func comes() {
    isTouched = true
    touched?()
  }
}
private final class Kept: Sendable {
  let on = Mutex<Set<LentWork.What>>([])
  var asSwitches: LentWork.Switches {
    .init(
      isOn: { what in self.on.withLock { $0.contains(what) } },
      set: { what, isOn in
        self.on.withLock { if isOn { _ = $0.insert(what) } else { _ = $0.remove(what) } }
      })
  }
}

@MainActor @Suite("helper.lent", .timeLimit(.minutes(1))) struct LentWorkTests {
  private let mac = Played()
  private let kept = Kept()
  private let home = URL.forTests.appending(path: "xt-\(UUID().uuidString.suffix(12))")

  private func work(_ on: Set<LentWork.What> = [.desk, .shell]) -> LentWork {
    kept.on.withLock { $0 = on }
    let one = OneProgram()
    return LentWork(
      .init(
        system: one, places: one, screen: mac, input: mac, never: NeverLent(ours: []),
        clock: SystemClock()), switches: kept.asSwitches,
      folders: .init(
        home: home.path(percentEncoded: false), closed: [],
        scraps: home.appending(path: "scraps")), sign: mac, clock: SystemClock())
  }
  private func asks(
    _ work: LentWork, _ method: HelperMethod, _ params: some Encodable
  ) async throws -> Result<JSONValue, HelperRefusal> {
    await work.answer(method, try jsonValue(params))
  }
  private func code(_ answer: Result<JSONValue, HelperRefusal>) -> ErrorCode? {
    if case .failure(let why) = answer { why.code } else { nil }
  }
  private func lend(_ n: Int = 1, screen: Bool = false, app: String? = nil, folder: String? = nil)
    -> NodeLendParams
  {
    NodeLendParams(
      lend: n, screen: screen, app: app, folder: folder, bot: "Juno", work: "Export the month")
  }

  @Test func itIsOffUntilItHasRunBetweenTwoMacs() { #expect(!LentWork.isOpen) }

  @Test func nothingIsLentBeforeTheOwnerTurnsItOnHere() async throws {
    let work = work([])
    #expect(work.can.map(\.switchOn) == [false, false])
    #expect(code(try await asks(work, .nodeDeskLend, lend(app: "Lake Notes"))) == .policyBlocked)
    work.sets(.shell, true)
    #expect(code(try await asks(work, .nodeDeskLend, lend(screen: true))) == .policyBlocked)
    #expect(work.loan == nil && mac.shown.isEmpty)
    mac.maySee = false
    #expect(work.can.map(\.permission) == [.missing, .notNeeded])
  }

  /// The very words that the daemon looks for. With one of them missing this Mac counts as one that lends nothing.
  @Test func itSaysWhatItCan() {
    let can = work().can
    #expect(can.map(\.name) == ["desk", "shell"])
    #expect(
      can[0].operations == [
        "desk_act", "desk_end", "desk_freeze", "desk_input", "desk_launch", "desk_lend",
        "desk_look", "desk_programs", "desk_release", "desk_sight", "desk_unlook",
      ])
    #expect(
      can[1].operations == ["desk_end", "desk_lend", "shell_look", "shell_start", "shell_stop"])
  }

  @Test func whileItIsLentThisMacSaysSo() async throws {
    let work = work()
    let answer = try await asks(work, .nodeDeskLend, lend(app: "lake notes")).get()
    let lent = try fromJSON(NodeLent.self, answer)
    #expect(lent.app?.id == notes.id && lent.width == 1440 && lent.height == 900)
    #expect(mac.isShown && mac.shown.map(\.bot) == ["Juno"])
    let sight = try await asks(work, .nodeDeskSight, NodeLendGen(lend: 1, gen: 0)).get()
    #expect(try fromJSON(VmSight.self, sight).app?.name == "Lake Notes")
    let scroll = NodeLendAct(
      lend: 1, gen: 0, target: VmTarget(x: 10, y: 10), act: VmDoing(kind: .scroll, dx: 0, dy: 20))
    _ = try await asks(work, .nodeDeskAct, scroll).get()
    #expect(mac.steps == 2)
    mac.comes()
    #expect(work.isHeld)
    #expect(code(try await asks(work, .nodeDeskAct, scroll)) == .staleControl)
    #expect(mac.steps == 2)
    work.letGoOn()
    _ = try await asks(work, .nodeDeskAct, scroll).get()
    work.ends()
    #expect(!mac.isShown && work.loan == nil)
    #expect(code(try await asks(work, .nodeDeskAct, scroll)) == .conflict)
  }

  @Test func aFolderIsLentWithoutTheScreen() async throws {
    try FileManager.default.createDirectory(
      at: home.appending(path: "work"), withIntermediateDirectories: true)
    defer { try? FileManager.default.removeItem(at: home) }
    let work = work([.shell])
    _ = try await asks(work, .nodeDeskLend, lend(folder: "~/work")).get()
    let start = NodeJobStart(lend: 1, job: 1, command: "echo here", minutes: 1)
    _ = try await asks(work, .nodeShellStart, start).get()
    let look = NodeJobLook(lend: 1, job: 1, from: 0, waitMs: 8000)
    let said = try fromJSON(
      NodeJobPiece.self, try await asks(work, .nodeShellLook, look).get())
    #expect(said.text == "here\n" && said.endedBy == .itself && said.exitCode == 0)
    #expect(code(try await asks(work, .nodeDeskSight, NodeLendGen(lend: 1, gen: 0))) == .conflict)
    #expect(code(try await asks(work, .nodeDeskLend, lend(2, folder: "~"))) == .policyBlocked)
    #expect(code(try await asks(work, .nodeShellStart, start)) == .conflict, "the first is over")
    _ = try await asks(work, .nodeDeskLend, lend(3, folder: "~/work")).get()
    await work.ended()
    #expect(!mac.isShown && work.loan == nil)
  }

  @Test func bothPartsAreSaidAtOnceAndEachIsAskedForItsOwn() async throws {
    let house = HelperHouse(
      data: home, vault: MemoryVault(), plan: { nil }, isOurs: { true }, run: RunFolder(data: home),
      table: SystemProcesses(), clock: TestClock(), network: NoNetwork(), log: { _ in })
    let parts = HelperParts(house: HouseWork(house: house, isOn: { true }), lent: work())
    let can = try fromJSON(
      NodeCapabilities.self, try await parts.answer(.nodeCapabilities, .object([:])).get())
    #expect(can.namespaces.map(\.name) == ["house", "desk", "shell"])
    let end = try await parts.answer(.nodeDeskEnd, jsonValue(NodeLendId(lend: 9))).get()
    #expect(end == .object(["ok": .bool(true)]), "nothing lent is no error")
    let files = await parts.answer(.nodeFileFolders, .object([:]))
    #expect(code(files) == .unsupported)
  }

  /// The daemon has words of its own for this code, and none for the one of the bot's own Mac.
  @Test func anOwnerInControlIsSomebodyAtThisMac() {
    #expect(HelperFailure(LentFault.desk(.owner)).code == .staleControl)
    #expect(HelperFailure(LentFault.held).code == .staleControl)
    #expect(HelperFailure(LentFault.desk(.tooLarge)).code == .tooLarge)
  }

  @Test func namesFromTheOtherMacStayInTheirPlace() {
    let loan = Loan(
      number: 1, sees: .program(notes), folder: "/homes/lake/work",
      bot: "Juno\n\n\u{202E}evil", work: String(repeating: "long ", count: 100))
    let line = LentWords.uses(loan)
    #expect(
      line == "Juno evil uses “Lake Notes” and runs commands in “work” on this Mac")
    #expect(LentWords.work(loan).count <= 170)
  }
}

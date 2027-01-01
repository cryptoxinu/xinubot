import Foundation
import Testing
import XinuDemo
import XinuProtocol
import XinuSigning
import XinuVerify

@testable import XinuCards
@testable import XinuFeatures
@testable import XinuSync

/// A further Mac that helps: what it may do is chosen on its page and signed, and nowhere else (R-683).
@MainActor @Suite("helper.page") struct HelperPageTests {
  private static let id: DeviceId = "dev_01JZ0000000000000000000LAP"
  private static let mark = String(repeating: "m", count: 43)

  private static func mac(here: String? = mark) -> NodeView {
    NodeView(
      id: id, name: "Old laptop", online: true, lastSeenAt: 1,
      line: "It is there, and may do nothing yet.", canHouse: here != nil, here: here)
  }

  private func opened(_ mac: NodeView = Self.mac()) async throws
    -> (demo: Demo, workspace: Workspace, stage: Stage, model: HelperModel)
  {
    let (demo, workspace) = try await open(.empty)
    await demo.daemon.set { $0.macs = NodesAnswer(open: true, nodes: [mac]) }
    let stage = Stage(host: workspace, catalog: Catalog(registrations))
    let model = HelperModel(Self.id, workspace: workspace, stage: stage)
    await model.read()
    return (demo, workspace, stage, model)
  }

  @Test("nothing is allowed until the owner names the house and signs")
  func theHouseIsChosenHere() async throws {
    let (demo, workspace, stage, model) = try await opened()
    #expect(model.mac?.house == nil && model.asksForHouse && model.house == nil)
    await model.allow()
    #expect(stage.signing == nil, "without a name there is nothing to sign")

    model.name = " Lake house "
    await model.allow()
    #expect(model.problem == nil && model.mac?.house == nil, "asked for is not signed")
    let item = try #require(stage.signing)
    let sheet = SigningModel(item, workspace: workspace) { stage.endSigning() }
    await sheet.load()
    guard case .owner(_, let change?, _, _) = sheet.content else {
      Issue.record("\(sheet.content)")
      return
    }
    #expect(change.contains(#""name":"Lake house""#) && change.contains(Self.mark))
    sheet.end(of: sheet.reading, isVisible: true)
    await sheet.sign()
    #expect(sheet.isDone)
    await model.read()
    #expect(model.mac?.house?.name == "Lake house" && !model.asksForHouse)
    #expect(await demo.daemon.settings.item("thing_setting", "node:\(Self.id):ns:house") != nil)
  }

  @Test func onlyAMacThatSaysWhereItIsCanBeAsked() async throws {
    let (_, _, stage, model) = try await opened(Self.mac(here: nil))
    #expect(!model.asksForHouse)
    model.name = "Lake house"
    await model.allow()
    #expect(stage.signing == nil)
  }

  @Test func aNameIsAsLongAsTheServerTakesIt() async throws {
    let (_, _, _, model) = try await opened()
    model.name = String(repeating: "x", count: 40)
    #expect(model.house != nil && !model.isTooLong)
    model.name += "x"
    #expect(model.house == nil && model.isTooLong)
  }

  @Test func aMacThatIsGoneIsSaidToBe() async throws {
    let (demo, _, _, model) = try await opened()
    await demo.daemon.set { $0.macs.nodes = [] }
    await model.read()
    #expect(model.isGone && model.mac == nil)
  }

  @Test func eachRefusalHasASentenceOfItsOwn() {
    func words(_ reason: String?, _ more: JSONObject = [:]) -> String {
      HelperModel.words(
        DaemonError.refused(
          ErrorBody(
            code: .conflict, message: "", retryable: false,
            details: reason.map { more.merging(["reason": .string($0)]) { $1 } })))
    }
    let plain = words(nil)
    let all = ["same_house", "has_mac", "name_taken", "moved"].map { words($0) }
    #expect(Set(all + [plain]).count == 5)
    #expect(words("other_house", ["name": .string("Lake house")]).contains("“Lake house”"))
    #expect(words("something new") == plain)
  }

  @Test func theSheetAsksAboutAHouseAndSaysHowToTakeItBack() throws {
    let key = "thing_setting node:\(Self.id):ns:house"
    let yes = RuleChange(
      "\(key): not set -> {\"mark\":\"m\",\"name\":\"Lake house\",\"v\":1} (loosens)\nIt may.")
    #expect(yes.title == "Use the things of a house through your Mac there")
    #expect(yes.takeBack?.contains("“Devices”") == true)
    let no = RuleChange("\(key): {\"mark\":\"m\",\"name\":\"Lake house\",\"v\":1} -> not set\nNo.")
    #expect(no.act == "Stop it" && no.takeBack == nil)
  }

  private static func lendable(
    can: NodeLending = NodeLending(desk: true, shell: true), lent: NodeLentNow? = nil
  ) -> NodeView {
    NodeView(
      id: id, name: "Old laptop", online: true, lastSeenAt: 1,
      line: "It is there, and may do nothing yet.", canHouse: false, canLend: can, lent: lent)
  }

  /// Each of the two has a yes of its own, and one says nothing for the other.
  @Test("its screen and its commands are lent one by one", arguments: Lending.allCases)
  func eachLendingIsSignedAlone(_ what: Lending) async throws {
    let (demo, workspace, stage, model) = try await opened(Self.lendable())
    #expect(model.lendings == Lending.allCases && !model.mayLend(what))
    await model.lend(what)
    #expect(!model.mayLend(what), "asked for is not signed")
    let sheet = SigningModel(try #require(stage.signing), workspace: workspace) {
      stage.endSigning()
    }
    await sheet.load()
    sheet.end(of: sheet.reading, isVisible: true)
    await sheet.sign()
    #expect(sheet.isDone)
    await model.read()
    #expect(Lending.allCases.filter(model.mayLend) == [what])
    let key = "node:\(Self.id):ns:\(what.rawValue)"
    #expect(await demo.daemon.settings.item("thing_setting", key) != nil)
  }

  @Test func aVersionThatLendsNothingShowsNothingOfIt() async throws {
    let (_, _, _, model) = try await opened()
    #expect(model.lendings.isEmpty)
  }

  @Test func whatIsOffAtThatMacIsNotOffered() async throws {
    let (_, _, _, model) = try await opened(
      Self.lendable(can: NodeLending(desk: true, shell: false)))
    #expect(model.lendings == [.desk])
  }

  @Test func theWorkThereEndsWithOneTap() async throws {
    let lent = NodeLentNow(
      what: "the whole screen", work: "sort the photos", bot: "Xinu", since: 1, held: false,
      computer: "lent:1")
    let (_, _, stage, model) = try await opened(Self.lendable(lent: lent))
    #expect(model.mac?.lent == lent)
    await model.endWork()
    #expect(model.problem == nil && model.mac != nil && model.mac?.lent == nil)
    #expect(stage.signing == nil, "it needs no signature")
  }

  @Test func theSheetSaysWhatIsLent() {
    func change(_ what: String, _ after: String) -> RuleChange {
      let before = after == "not set" ? #"{"v":1}"# : "not set"
      return RuleChange(
        "thing_setting node:\(Self.id):ns:\(what): \(before) -> \(after) (loosens)\nIt may.")
    }
    #expect(change("desk", #"{"v":1}"#).title == "Use the screen of your other Mac when you ask")
    #expect(change("shell", #"{"v":1}"#).title == "Run commands on your other Mac when you ask")
    for what in ["desk", "shell"] {
      #expect(change(what, #"{"v":1}"#).takeBack?.contains("“Devices”") == true)
      #expect(change(what, "not set").takeBack == nil)
    }
  }

  @Test func theOwnerReadsWhatAHelperIsBeforeItIsLetIn() {
    let body = OwnerBody.device(
      OwnerDevice(
        expiresAt: 0, epoch: 0, deviceId: "", nonce: "", offerId: "o", offerIssuedAt: 0,
        offerExpiresAt: 0, name: "Old laptop", deviceKind: .node, signPub: "", approvePub: nil,
        link: nil, hostInstalled: false))
    #expect(OwnerWords.fields(body).map(\.value) == ["Old laptop", "Mac that helps", "No"])
    let warning = OwnerWords.warning(body, now: .now) ?? ""
    #expect(warning.contains("may do nothing at all until you choose"))
    #expect(!warning.contains("read all your talks"))
  }

  /// It began nothing and reads nothing, so nothing is asked before it goes.
  @Test func aHelperGoesWithoutAQuestion() async throws {
    let (demo, _, _, model) = try await opened()
    await demo.daemon.enrol(other: Self.id, name: "Old laptop")
    await demo.daemon.name(Self.id, "Old laptop", .node)
    await model.asksToRemove()
    let removal = try #require(model.removal)
    #expect(removal.isHelper && removal.canRemove && !removal.stopsWork)
    await removal.remove()
    #expect(removal.isOver)
  }
}

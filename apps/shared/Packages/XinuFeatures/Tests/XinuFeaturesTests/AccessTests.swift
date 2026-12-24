import Foundation
import Look
import SwiftUI
import Testing
import XinuDemo
import XinuProtocol
import XinuSigning
import XinuSync

@testable import XinuCards
@testable import XinuFeatures

@MainActor @Suite("access.app") struct AccessTests {
  private func sheet(_ body: OwnerBody, _ workspace: Workspace) async -> SigningModel {
    let model = SigningModel(
      SigningItem(request: .owner(body), card: nil), workspace: workspace
    ) {}
    await model.load()
    return model
  }

  private func faces(_ demo: Demo) -> [String] { demo.vault.state.withLock { $0.prompts } }

  @Test func oneSignatureTurnsItOnAndOneTapTakesItBack() async throws {
    let (demo, workspace) = try await open(.empty)
    let access = AccessModel(workspace: workspace)
    await access.load()
    #expect(!access.isFull(nil) && access.manifest != nil)

    let body = try #require(try await access.turnOn(nil))
    #expect(!access.isFull(nil), "asked for is not signed")
    let model = SigningModel(
      SigningItem(request: .owner(body), card: nil), workspace: workspace
    ) {}
    model.end(of: model.reading, isVisible: true)
    await model.load()
    guard case .owner(_, let text?) = model.content else {
      Issue.record("no text")
      return
    }
    #expect(ChangeWords.isFullAccess(text))
    #expect(!model.canSign, "it has not been read")
    model.end(of: model.reading, isVisible: true)
    await model.sign()
    #expect(model.problem == nil && model.isDone)
    #expect(faces(demo) == ["Turn on full access"])
    await access.load()
    #expect(access.isFull(nil) && access.isFull("poppy") && !access.hasNews(nil))
    #expect(access.sends(to: .known), "the same signature covers mail to people the owner knows")
    #expect(PeopleKind.shown.filter { access.sends(to: $0) } == [.known])

    #expect(try await access.askFirst(nil) == nil, "nothing to sign")
    #expect(!access.isFull(nil) && !access.isFull("poppy"))
    #expect(faces(demo).count == 1)
  }

  @Test func theChoiceOfABotGoesBeforeThatOfEveryBot() async throws {
    let (_, workspace) = try await open(.empty)
    let list = Rules.FullAccess(manifest: "new")
    func item(_ key: String, _ value: JSONValue, counts: Bool = true) -> Rules.Item {
      Rules.Item(kind: "thing_setting", key: key, value: value, counts: counts)
    }
    func full(_ list: String) -> JSONValue {
      .object(["choice": .string("on"), "manifest": .string(list)])
    }
    let access = AccessModel(
      workspace: workspace,
      rules: Rules(
        items: [
          item("full_access", full("old")), item("ledger.full_access", .string("ask_first")),
          item("scout.full_access", full("new"), counts: false),
          item("send.new", .string("send"), counts: false),
        ], fullAccess: list))
    #expect(access.isFull(nil) && access.isFull("poppy") && access.hasNews("poppy"))
    #expect(!access.isFull("ledger") && !access.hasNews("ledger"))
    #expect(!access.isFull("scout"), "a signature that no longer holds gives nothing")
    #expect(!access.sends(to: .new))
    #expect(access.own == ["ledger", "scout"])
  }

  @Test func aDaemonWithoutTheListOffersNothing() async throws {
    let (demo, workspace) = try await open(.empty)
    await demo.daemon.turn { $0.manifest = nil }
    let access = AccessModel(workspace: workspace)
    await access.load()
    #expect(access.rules != nil && access.manifest == nil)
    #expect(try await access.turnOn(nil) == nil)
    #expect(await demo.daemon.seen.allSatisfy { !$0.path.hasPrefix("/policy/pending") })
  }

  /// Nobody signs what the sheet cannot show.
  @Test func anotherTextOrNoneCannotBeSigned() async throws {
    let (_, workspace) = try await open(.empty)
    func change(_ id: String, _ digest: String) -> OwnerBody {
      .policy(
        OwnerPolicy(
          expiresAt: 0, epoch: 0, deviceId: "", nonce: "", pendingId: id, diffDigest: digest,
          policyVersion: 3))
    }
    for body in [change("prp_1", sha256Hex("another text")), change("prp_9", sha256Hex("text"))] {
      let model = await sheet(body, workspace)
      guard case .refused = model.content else {
        Issue.record("it was shown")
        continue
      }
      model.end(of: model.reading, isVisible: true)
      #expect(!model.canSign)
    }
    let good = await sheet(change("prp_1", sha256Hex(Samples.diff)), workspace)
    good.end(of: good.reading, isVisible: true)
    #expect(good.canSign)
  }

  /// The sheet can be open before the link is up. It asks again when the link comes, and does not give up.
  @Test func theSheetWaitsForTheLink() async throws {
    let (demo, workspace) = try await open(.empty)
    await demo.daemon.turn {
      $0.unreachable = .noInternet
      $0.cut()
    }
    try await eventually("the link is gone") { !workspace.link.isLive }
    let model = await sheet(
      .policy(
        OwnerPolicy(
          expiresAt: 0, epoch: 0, deviceId: "", nonce: "", pendingId: "prp_1",
          diffDigest: sha256Hex(Samples.diff), policyVersion: 3)), workspace)
    guard case .loading = model.content else {
      Issue.record("it gave up")
      return
    }
    #expect(!model.canSign && model.hint != nil)
    await demo.daemon.turn { $0.unreachable = nil }
    try await eventually("the link is back") { workspace.link.isLive }
    await model.load()
    model.end(of: model.reading, isVisible: true)
    #expect(model.canSign)
  }

  /// The card of a version that can do more: its button leads to the same signature.
  @Test func theCardOfANewVersionIsSignedAsAChangeOfTheRules() async throws {
    let (demo, workspace) = try await open(.empty)
    let card = Samples().card(Samples.proposal(oneLine: "More", Samples.newAccess))
    let settings = [(key: "full_access", value: JSONValue.string("newer"))]
    guard case .proposal(let shown) = card.body else { return }
    await demo.daemon.turn {
      _ = $0.wait(for: settings, saying: Samples.newAccess, as: shown.proposalId)
    }
    await demo.daemon.add(card: card)
    try await eventually("the card is here") { try await workspace.store.card(card.id) != nil }
    let stage = Stage(host: workspace, catalog: Catalog(registrations))
    let actions = stage.catalog.actions(card, CardStatus())
    #expect(actions.map(\.id) == ["keep", "drop"])
    #expect(actions.map { String(localized: $0.title) } == ["Turn on", "Not now"])
    await stage.perform(actions[0].effect, card: card)
    let item = try #require(stage.signing)
    let model = SigningModel(item, workspace: workspace) {}
    await model.load()
    model.end(of: model.reading, isVisible: true)
    await model.sign()
    #expect(model.problem == nil && model.isDone)
    #expect(await demo.daemon.settings["full_access"] == .string("newer"))
    try await eventually("the card is done") {
      try await workspace.store.card(card.id)?.state != .open
    }
  }

  @Test func everyLineOfAChangeIsShown() {
    #expect(
      ChangeWords.lines(
        "thing_setting a.b: not set -> \"on\"\nFull access for every bot.\nWhat this turns on:\n• Read\n• Write: all\nEnd."
      )
        == [
          .exact("thing_setting a.b: not set -> \"on\""), .plain("Full access for every bot."),
          .heading("What this turns on:"), .point("Read"),
          .point("Write: all"), .plain("End."),
        ])
    #expect(ChangeWords.isDiff("- Old\n+ New") && !ChangeWords.isDiff(Samples.access))
  }

  // MARK: Pictures

  private func expectAlike(_ name: String, _ view: some View) {
    let problems = LookPicture.check(view.padding(.vertical, Space.l), name)
    #expect(problems.isEmpty, "\(problems.joined(separator: "\n"))")
  }

  @Test func theSheetOfFullAccess() {
    let body = OwnerBody.policy(
      OwnerPolicy(
        expiresAt: 0, epoch: 0, deviceId: "", nonce: "", pendingId: "prp_1",
        diffDigest: sha256Hex(Samples.access), policyVersion: 3))
    expectAlike(
      "access-sheet",
      VStack(alignment: .leading, spacing: 0) { OwnerPage(request: body, change: Samples.access) }
        .padding(.horizontal, Space.page))
  }
}

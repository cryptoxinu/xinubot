import Foundation
import Look
import SwiftUI
import Testing
import XinuDemo
import XinuProtocol
import XinuSync

@testable import XinuCards
@testable import XinuFeatures

/// Folders and permissions on the page of full access.
@MainActor @Suite("access.shares") struct SharesTests {
  private func opened() async throws -> (Demo, Workspace, AccessModel) {
    let (demo, workspace) = try await open()
    let access = AccessModel(workspace: workspace)
    await access.load()
    return (demo, workspace, access)
  }

  private func sheet(_ request: SigningRequest, _ workspace: Workspace) async -> SigningModel {
    let model = SigningModel(SigningItem(request: request, card: nil), workspace: workspace) {}
    await model.load()
    #expect(!model.canSign, "it has not been read")
    model.end(of: model.reading, isVisible: true)
    return model
  }

  private func faces(_ demo: Demo) -> Int { demo.vault.state.withLock { $0.prompts.count } }

  @Test func oneTapTakesAFolderBack() async throws {
    let (demo, _, access) = try await opened()
    #expect(access.folders.map(\.label) == ["Taxes", "Plans"])
    #expect(try await access.close(access.folders[0]) == nil, "nothing to sign")
    #expect(access.folders.map(\.label) == ["Plans"])
    #expect(faces(demo) == 0)
  }

  @Test func oneSignatureChangesAFolder() async throws {
    let (demo, workspace, access) = try await opened()
    await demo.daemon.set { $0.copiedBy = ["/Users/me/Documents/Taxes": "iCloud"] }
    let request = try #require(try await access.change(access.folders[0], mayWrite: true))
    guard case .owner(.folder(let folder)) = request else {
      Issue.record("another request")
      return
    }
    // The Mac takes the signature only when it names the service as the Mac does.
    #expect(folder.copiedBy == "iCloud")
    let ask = OwnerWords.fields(.folder(folder)).first { $0.name == "Before a change" }
    #expect(ask?.value == "Your bots ask each time")
    await access.load()
    #expect(access.folders.first?.mayWrite == false, "asked for is not signed")

    let model = await sheet(request, workspace)
    await model.sign()
    #expect(model.problem == nil && model.isDone)
    await access.load()
    #expect(access.folders.count == 2, "it takes the place of the one before")
    #expect(access.folders.first { $0.label == "Taxes" }?.mayWrite == true)
    #expect(faces(demo) == 1)
  }

  /// A permission is a term of a sheet, so that sheet is read and signed.
  @Test func oneSignatureChangesAPermission() async throws {
    let (demo, workspace, access) = try await opened()
    let old = try #require(access.grants(of: "poppy").first?.body)
    let more = try #require(try await access.change(old, tainted: true))
    guard case .mandate(let sheets) = more, let asked = sheets.first?.fresh.first?.grant else {
      Issue.record("another request")
      return
    }
    #expect(sheets.count == 1 && sheets[0].sheet.mandateId == old.mandateId)
    #expect(
      asked.coversTainted && !asked.coversDisclosure, "what the sheet shows is what is signed")
    await access.load()
    #expect(access.grants(of: "poppy").first?.body == old, "asked for is not signed")
    let model = await sheet(more, workspace)
    await model.sign()
    #expect(model.problem == nil && model.isDone)
    await access.load()
    let now = access.grants(of: nil).filter(\.counts).compactMap(\.body)
    #expect(now.count == 1 && now.first?.coversTainted == true)
    #expect(now.first?.grantId == asked.grantId && now.first?.subject == old.subject)
    #expect(faces(demo) == 1)

    // The same way back: it covers less then, and not both.
    let first = try #require(now.first)
    let less = try #require(try await access.change(first, tainted: false))
    guard case .mandate(let next) = less else {
      Issue.record("another request")
      return
    }
    #expect(next.first?.fresh.map(\.grant.coversTainted) == [false])
  }

  @Test func aPermissionOfAFolderThatWasSharedAgain() async throws {
    let (demo, workspace, access) = try await opened()
    let old = try #require(access.grants(of: nil).first { !$0.counts })
    #expect(SharesView.why(old).contains("shared this folder again"))
    let (body, now) = (try #require(old.body), try #require(old.folder?.now))
    let request = try #require(try await access.change(body, folder: now))
    let model = await sheet(request, workspace)
    await model.sign()
    #expect(model.problem == nil && model.isDone)
    await access.load()
    let grants = access.grants(of: nil)
    #expect(grants.count == 2 && grants.allSatisfy(\.counts), "the old one is gone")
    #expect(faces(demo) == 1)

    let folder = try #require(access.folders.first { $0.folderId == now })
    _ = try await access.close(folder)
    let stopped = try #require(access.grants(of: nil).first { !$0.counts })
    #expect(stopped.folder?.label == "Plans" && stopped.folder?.now == nil)
    #expect(SharesView.why(stopped).contains("Share it again"))
  }

  @Test func oneTapMakesItAskAgain() async throws {
    let (demo, _, access) = try await opened()
    #expect(access.grants(of: "poppy").count == 2 && access.grants(of: "scout").isEmpty)
    for grant in access.grants(of: nil) {
      #expect(try await access.end(grant) == nil, "nothing to sign")
    }
    #expect(access.grants(of: nil).isEmpty)
    #expect(faces(demo) == 0)
  }

  /// What a newer Mac says of a permission, and nobody here knows, hides nothing of the rest.
  @Test func anUnknownPermissionTakesNothingAway() throws {
    let text =
      #"{"items":[],"pending":[],"grants":[{"id":"grt_1","state":"in_force","counts":true,"body":{"v":9}}]}"#
    let rules = try JSONDecoder().decode(Rules.self, from: Data(text.utf8))
    #expect(rules.grants?.count == 1 && rules.grants?.first?.body == nil)
    #expect(rules.folders == nil)
  }

  @Test func aBotHasItsNameAndNotItsId() {
    let poppy = BotFace(slug: "poppy", name: "Poppy B.", shape: .egg, colour: .tomato)
    #expect(SharesView.name(of: "poppy", in: [poppy]) == "Poppy B.")
    #expect(SharesView.name(of: "old-helper", in: [poppy]) == "Old Helper")
  }

  /// What ends within a week stands apart, with what stopped, and says when it ends and how often it can still be used.
  @Test func whatEndsSoonStandsApart() throws {
    let now = Date(timeIntervalSince1970: 1_800_000_000)
    var body = try #require(Samples().grants.first?.body)
    body.notAfter = now.addingTimeInterval(8 * 86_400).millis
    #expect(!SharesView.isLate(Rules.Grant(id: "g", counts: true, body: body), now: now))
    #expect(SharesView.isLate(Rules.Grant(id: "g", counts: false, body: body), now: now))
    body.notAfter = now.addingTimeInterval(6 * 86_400).millis
    body.maxUses = 5
    let used = Rules.Grant(id: "g", counts: true, body: body, uses: 3)
    #expect(SharesView.isLate(used, now: now))
    #expect(SharesView.end(used, body, now: now).hasSuffix(", 2 times more at most"))
    let stopped = Rules.Grant(id: "g", counts: false, body: body, state: "suspended")
    #expect(SharesView.why(stopped) == "This waits for a new signature. Until then it asks.")
  }

  @Test func howItLooks() async throws {
    let (_, workspace, _) = try await opened()
    let now = Date(timeIntervalSince1970: 1_800_000_000)
    let rules = Rules(items: [], folders: Samples.folders, grants: Samples(now: now).grants)
    let view = SharesView(
      bot: nil, access: AccessModel(workspace: workspace, rules: rules),
      bots: [BotFace(slug: "poppy", name: "Poppy", shape: .egg, colour: .tomato)],
      now: now, stage: Stage(host: workspace, catalog: Catalog(registrations)),
      go: { _ in }, act: { _ in })
    let problems = LookPicture.check(
      view.padding(.vertical, Space.l), "access-shares", hasMenu: true)
    #expect(problems.isEmpty, "\(problems.joined(separator: "\n"))")
  }
}

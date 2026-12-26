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

  @Test func oneSignatureChangesAPermission() async throws {
    let (demo, workspace, access) = try await opened()
    let old = try #require(access.grants(of: "poppy").first?.body)
    let request = try #require(try await access.change(old, tainted: true))
    guard case .grant(let asked, _) = request else {
      Issue.record("another request")
      return
    }
    #expect(
      asked.coversTainted && !asked.coversDisclosure, "what the sheet shows is what is signed")
    let model = await sheet(request, workspace)
    await model.sign()
    #expect(model.problem == nil && model.isDone)
    await access.load()
    let now = access.grants(of: nil).filter(\.counts).compactMap(\.body)
    #expect(now.count == 1 && now.first?.coversTainted == true)
    #expect(now.first?.grantId == asked.grantId && now.first?.subject == old.subject)
    #expect(faces(demo) == 1)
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

  /// One that is put away on its sheet does not wait on the page of the rules.
  @Test func aPermissionIsDeclinedOnItsSheet() async throws {
    let (_, workspace, access) = try await opened()
    let old = try #require(access.grants(of: nil).first?.body)
    let request = try #require(try await access.change(old, disclosure: true))
    let waiting: WaitingChanges = try await workspace.load("/policy")
    let change = try #require(waiting.pending.first { $0.grant != nil })
    // The page of the rules leads to the same sheet.
    guard case .grant(let same, let id)? = OwnerAsk.request(change, version: 3) else {
      Issue.record("it cannot be signed there")
      return
    }
    #expect(same.coversDisclosure && id == change.pendingId)
    let model = await sheet(request, workspace)
    await model.decline()
    let after: WaitingChanges = try await workspace.load("/policy")
    #expect(!after.pending.contains { $0.grant != nil })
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

  @Test func howItLooks() async throws {
    let (_, workspace, _) = try await opened()
    let rules = Rules(items: [], folders: Samples.folders, grants: Samples().grants)
    let view = SharesView(
      bot: nil, access: AccessModel(workspace: workspace, rules: rules), bots: [], go: { _ in },
      act: { _ in })
    let problems = LookPicture.check(view.padding(.vertical, Space.l), "access-shares")
    #expect(problems.isEmpty, "\(problems.joined(separator: "\n"))")
  }
}

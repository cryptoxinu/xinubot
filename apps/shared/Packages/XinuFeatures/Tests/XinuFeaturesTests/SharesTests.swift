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
    let paused = try #require(SharesView.Permission(old, now: workspace.now()))
    #expect(paused.group == .inactive && paused.status.contains("shared this folder again"))
    #expect(paused.status.contains("sign again"))
    #expect(!paused.status.contains("Allowed until"))
    let (body, now) = (try #require(old.body), try #require(old.folder?.now))
    let request = try #require(try await access.change(body, folder: now))
    let model = await sheet(request, workspace)
    #expect(faces(demo) == 0)
    await access.load()
    #expect(access.grants(of: nil).contains { $0.id == old.id && !$0.counts })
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
    let closed = try #require(SharesView.Permission(stopped, now: workspace.now()))
    #expect(closed.group == .inactive && closed.status.contains("Share it again"))
    #expect(closed.status.contains("sign"))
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

  @Test func theRenewalWeekIncludesItsFirstInstantAndEndsAtExpiry() throws {
    let now = Date(timeIntervalSince1970: 1_800_000_000)
    var body = try #require(Samples(now: now).grants.first?.body)
    let end = now.addingTimeInterval(7 * 86_400)
    body.notAfter = end.millis
    let grant = Rules.Grant(id: "g", counts: true, body: body)
    let early = try #require(SharesView.Permission(grant, now: now.addingTimeInterval(-1)))
    #expect(early.group == .active)
    let due = try #require(SharesView.Permission(grant, now: now))
    #expect(due.group == .expiring)
    #expect(due.status == "Allowed until \(Words.moment(end, now: now))")
    let expired = try #require(SharesView.Permission(grant, now: end))
    #expect(expired.group == .inactive)
    #expect(expired.status == "Expired \(Words.at(end, now: end))")
  }

  @Test func aFutureDateDoesNotMakeAStoppedPermissionActive() throws {
    let now = Date(timeIntervalSince1970: 1_800_000_000)
    var body = try #require(Samples(now: now).grants.first?.body)
    body.maxUses = 5
    for uses in [3, 4, 5] {
      let grant = Rules.Grant(id: "g", counts: true, body: body, uses: uses)
      let permission = try #require(SharesView.Permission(grant, now: now))
      #expect(permission.group == (uses == 5 ? .inactive : .active))
      if uses == 3 { #expect(permission.status.hasSuffix("2 uses left")) }
      if uses == 4 { #expect(permission.status.hasSuffix("1 use left")) }
      if uses == 5 { #expect(permission.status == "No uses left") }
    }
    let limited = Rules.Grant(id: "g", counts: true, body: body)
    let unknown = try #require(SharesView.Permission(limited, now: now))
    #expect(unknown.status.hasSuffix("5 uses in total"))
    let stopped = Rules.Grant(id: "g", counts: false, body: body, state: "suspended")
    let paused = try #require(SharesView.Permission(stopped, now: now))
    #expect(paused.group == .inactive && paused.status == "Paused until you sign again")
  }

  @Test func calendarLimitsFollowTheSignedConditions() throws {
    var body = try #require(Samples().grants.first?.body)
    body.perDay = 3
    let options: [[Condition]] = [
      [], [.invitation], [.sharedCalendar], [.invitation, .sharedCalendar],
    ]
    for covers in options {
      body.covers = covers
      let words = SharesView.conditions(body)
      #expect(words.contains("visible only to you") == !covers.contains(.sharedCalendar))
      #expect(words.contains("no guests") == !covers.contains(.invitation))
      #expect(words.contains("Up to 3 a day"))
    }
  }

  @Test func automaticApprovalNamesBothConditions() throws {
    var body = try #require(Samples().grants.first?.body)
    for outside in [false, true] {
      for privateInfo in [false, true] {
        body.coversTainted = outside
        body.coversDisclosure = privateInfo
        let words = SharesView.conditions(body)
        #expect(words.contains(outside ? "even after" : "hasn’t read"))
        #expect(words.contains(privateInfo ? "may share" : "won’t share"))
        #expect(words.contains("outside text") && words.contains("private information"))
      }
    }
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

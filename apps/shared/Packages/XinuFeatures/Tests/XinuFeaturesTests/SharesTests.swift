import Foundation
import Look
import SwiftUI
import Testing
import XinuDemo
import XinuProtocol
import XinuSync

@testable import XinuCards
@testable import XinuFeatures

#if os(macOS)
  import AppKit
#endif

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

  /// The sentences are held against the policy of the daemon in `daemon/test/policy/sentences.test.ts`. Both sides read
  /// the same file, so none of them can say something else here.
  @Test func aPermissionSaysWhatThePolicyDoes() throws {
    struct Row: Decodable {
      let kind: String
      let coversTainted: Bool
      let coversDisclosure: Bool
      let words: String
    }
    var root = URL(filePath: #filePath)
    for _ in 0..<7 { root.deleteLastPathComponent() }
    let file = root.appending(path: "proto/fixtures/permission-words.json")
    let rows = try JSONDecoder().decode([Row].self, from: Data(contentsOf: file))
    #expect(rows.count == 9)
    let samples = Samples()
    let account = Subject.account(AccountSubject(account: "me@example.com"))
    let person = Subject.contact(ContactSubject(account: "me@example.com", handle: "a@example.com"))
    for row in rows {
      var body =
        switch row.kind {
        case "send": samples.grant(samples.action(), person)
        case "disclose":
          samples.grant(samples.action(tool: "mcp:tickets", operation: "disclose"), account)
        default: samples.grant(samples.action(tool: "mcp:tickets:add", operation: "call"), account)
        }
      (body.coversTainted, body.coversDisclosure) = (row.coversTainted, row.coversDisclosure)
      #expect(SharesView.conditions(body) == row.words)
      let fields = GrantWords.fields(body, bot: "Poppy", now: samples.now, saysCovers: true)
      // A permission to send lets nothing go in this version, and its sheet says so.
      let waits = fields.first { $0.name == "For now" }?.value
      #expect((waits?.contains("waits for your Send") == true) == (row.kind == "send"))
      let said = fields.suffix(row.kind == "disclose" ? 1 : 2).map(\.value)
      #expect(said.joined(separator: " ") == row.words)
    }
  }

  #if os(macOS)
    /// A window that nobody sees, with the page in it. Its buttons are found by their name and pressed where they stand.
    @MainActor private final class Shown {
      private let window: NSWindow

      init(_ view: some View) {
        let host = NSHostingView(rootView: view.frame(width: 393))
        window = NSWindow(
          contentRect: NSRect(x: -9000, y: -9000, width: 393, height: 1_400),
          styleMask: [.borderless], backing: .buffered, defer: false)
        window.isReleasedWhenClosed = false
        window.alphaValue = 0
        window.contentView = host
        window.orderFrontRegardless()
        host.layoutSubtreeIfNeeded()
        // SwiftUI makes its tree for assistive technology only where one asks for it.
        let set = Selector(("accessibilitySetValue:forAttribute:"))
        NSApplication.shared.perform(set, with: true as NSNumber, with: "AXEnhancedUserInterface")
        RunLoop.main.run(until: .now.addingTimeInterval(0.2))
      }

      deinit { MainActor.assumeIsolated { window.close() } }

      /// The elements of SwiftUI answer as the protocol says, and do not say that they are of it. A plain cast finds none.
      private static func element(_ one: Any) -> (any NSAccessibilityProtocol)? {
        let one = one as AnyObject
        let asks = [
          "accessibilityIdentifier", "accessibilityLabel", "accessibilityFrame",
          "accessibilityChildren", "accessibilityPerformPress",
        ]
        guard asks.allSatisfy({ one.responds(to: NSSelectorFromString($0)) }) else { return nil }
        return unsafeBitCast(one, to: (any NSAccessibilityProtocol).self)
      }

      func find(_ id: String) -> (any NSAccessibilityProtocol)? {
        func look(_ all: [Any]) -> (any NSAccessibilityProtocol)? {
          for one in all.compactMap(Self.element) {
            if one.accessibilityIdentifier() == id { return one }
            if let inside = look(one.accessibilityChildren() ?? []) { return inside }
          }
          return nil
        }
        return look(window.contentView?.accessibilityChildren() ?? [])
      }
    }

    /// What leads on is a button like the one that ends it, and pressing it signs nothing by itself.
    @Test func whatLeadsOnIsAButtonAndOnlyAsks() async throws {
      let (demo, workspace, access) = try await opened()
      let folder = try #require(access.folders.first)
      let before = access.grants(of: nil)
      let paused = try #require(before.first { $0.folder?.now != nil })
      var places: [XinuFeatures.Place] = []
      var asks: [@MainActor () async throws -> SigningRequest?] = []
      let shown = Shown(
        SharesView(
          bot: nil, access: access, bots: [], now: workspace.now(),
          stage: Stage(host: workspace, catalog: Catalog(registrations)),
          go: { places.append($0) }, act: { asks.append($0) }))

      let share = try #require(shown.find("access.share"))
      let stop = try #require(shown.find("access.folder.\(folder.id).close"))
      #expect(share.accessibilityLabel() == "Share a folder")
      #expect(abs(share.accessibilityFrame().height - stop.accessibilityFrame().height) < 1)
      #expect(share.accessibilityPerformPress())
      #expect(places == [.folder] && asks.isEmpty)

      let review = try #require(shown.find("access.grant.\(paused.id).again"))
      let end = try #require(shown.find("access.grant.\(paused.id).end"))
      #expect(review.accessibilityLabel()?.hasPrefix("Review and sign. ") == true)
      #expect(abs(review.accessibilityFrame().height - end.accessibilityFrame().height) < 1)
      #expect(review.accessibilityPerformPress())
      #expect(places == [.folder] && asks.count == 1)

      let ask = try #require(asks.first)
      let request = try await ask()
      guard case .mandate = request else {
        Issue.record("another request")
        return
      }
      await access.load()
      #expect(access.grants(of: nil).map(\.id) == before.map(\.id), "asked for is not signed")
      #expect(faces(demo) == 0)
    }
  #endif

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

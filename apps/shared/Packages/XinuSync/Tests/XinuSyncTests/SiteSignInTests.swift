import Foundation
import Testing
import XinuPlatform
import XinuProtocol
import XinuSecurity
import XinuSigning
import XinuStore

@testable import XinuSync

/// The way of a login from this device into one page of a site.
@MainActor @Suite struct SiteSignInTests {
  private let account = "acc_01JZ0000000000000000000001"
  private let card = "crd_01JZ0000000000000000000001"
  private let page = "https://shop.example/login"
  private let word = "a-good-password"

  private func open(
    mirror: any MirrorVault = MemoryVault(),
    _ change: @escaping @Sendable (inout FakeSite) -> Void = { _ in }
  ) async throws -> (FakeDaemon, Device, Workspace) {
    let daemon = FakeDaemon()
    var site = FakeSite(account, page: page)
    change(&site)
    await daemon.add(thread: plainThread())
    await daemon.add(
      card: CardRecord(
        id: card, threadId: thread, state: .open, createdBy: .engine,
        body: .signIn(
          SignInCard(
            accountId: account, reason: "expired", name: "Shop", of: .site,
            site: FakeDaemon.page(of: site, until: Date().millis + 900_000)))))
    await daemon.turn { [site, card] in $0.sites.pages[card] = site }
    let device = try await Device(daemon, id: "dev_1", mirror: mirror)
    return (daemon, device, try await device.open())
  }

  private func token(_ workspace: Workspace, _ stage: StageAnswer) async throws -> String {
    _ = try await workspace.hand("sam@example.com", as: "username", to: stage)
    return try #require(try await workspace.hand(word, as: "password", to: stage).token)
  }

  private func sign(
    _ workspace: Workspace, _ stage: StageAnswer, _ token: String, address: String? = nil
  ) async throws -> OwnerSigned {
    try await workspace.signFill(
      OwnerSiteFill(
        expiresAt: 0, epoch: 0, deviceId: "", nonce: "", account: account,
        address: address ?? stage.address, attempt: stage.attempt, token: token, keep: false),
      reason: "Sign in to shop.example", ifStill: { true })
  }

  @Test func aLoginGoesIntoThePageOnceAndStaysNowhere() async throws {
    let (daemon, _, workspace) = try await open()
    let stage = try await workspace.beginSignIn(at: account, card: card, from: .sheet)
    #expect(stage.address == page)
    #expect(workspace.openSignIn == stage.stageId)
    let signed = try await sign(workspace, stage, token(workspace, stage))
    let answer = try await workspace.fill(signed, shown: stage, at: account, as: UUID())
    #expect(answer.ok)
    #expect(workspace.openSignIn == nil)
    #expect(await daemon.sites.typed.map(\.value) == ["sam@example.com", word])
    #expect(await daemon.sites.signed.map(\.address) == [page])
    // Nothing of it waits here, and the signed text names no part of the login.
    #expect(try await workspace.store.outbox().isEmpty)
    #expect(!signed.body.contains(word) && !signed.body.contains("sam@"))
  }

  /// Every file that the app leaves on this device, what it says of an error, and its notices.
  @Test func noFileHasAnythingOfALogin() async throws {
    let folder = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString)
    defer { try? FileManager.default.removeItem(at: folder) }
    let (daemon, device, workspace) = try await open(mirror: FolderVault(folder: folder)) {
      $0.code = "246810"
    }
    let stage = try await workspace.beginSignIn(at: account, card: card, from: .sheet)
    let signed = try await sign(workspace, stage, token(workspace, stage))
    _ = try await workspace.fill(signed, shown: stage, at: account, as: UUID())
    let second = try await workspace.beginSignIn(at: account, card: card, from: .code)
    await daemon.turn { $0.lostRoutes["/code"] = 1 }
    let secrets = ["sam@example.com", word, "246810"]
    do {
      _ = try await workspace.hand("246810", as: "code", to: second)
      Issue.record("its answer was lost")
    } catch {
      for secret in secrets { #expect(!"\(error)".contains(secret)) }
    }
    let notes = device.notifier.state.withLock { "\($0.notes) \($0.shown)" }
    for secret in secrets { #expect(!notes.contains(secret)) }
    await workspace.close()
    let files = try #require(
      FileManager.default.enumerator(at: folder, includingPropertiesForKeys: nil)
    ).allObjects.compactMap { $0 as? URL }
    #expect(!files.isEmpty)
    for file in files {
      guard let data = try? Data(contentsOf: file) else { continue }
      for secret in secrets {
        #expect(data.range(of: Data(secret.utf8)) == nil, "\(file.lastPathComponent)")
      }
    }
  }

  /// The answer of the last field is lost. Nobody may send it again, so the sheet begins once more.
  @Test func aFieldWhoseAnswerIsLostIsNotSentAgain() async throws {
    let (daemon, _, workspace) = try await open()
    let stage = try await workspace.beginSignIn(at: account, card: card, from: .sheet)
    await daemon.turn { $0.lostRoutes["/password"] = 1 }
    await #expect(throws: NoWord.self) { try await token(workspace, stage) }
    try await Task.sleep(for: .milliseconds(50))
    let word = word
    #expect(await daemon.sites.taken.filter { $0.value == word }.count == 1)
    #expect(await daemon.seen.filter { $0.path.hasSuffix("/password") }.count == 1)
  }

  /// The signed request is another matter: the same one asks again how it went, and nothing is typed twice.
  @Test func aLostAnswerOfTheSignatureIsAskedForAgain() async throws {
    let (daemon, _, workspace) = try await open()
    let stage = try await workspace.beginSignIn(at: account, card: card, from: .sheet)
    let signed = try await sign(workspace, stage, token(workspace, stage))
    await daemon.turn { $0.lostRoutes["/fill"] = 1 }
    let answer = try await workspace.fill(signed, shown: stage, at: account, as: UUID())
    #expect(answer.ok)
    let sent = await daemon.seen.filter { $0.path.hasSuffix("/fill") }
    #expect(sent.count == 2 && Set(sent.map(\.body)).count == 1)
    #expect(await daemon.sites.typed.count == 2)
  }

  /// What was signed is not what the sheet showed, so it does not leave this device.
  @Test func aSignatureForAnotherAddressGoesNowhere() async throws {
    let (daemon, _, workspace) = try await open()
    let stage = try await workspace.beginSignIn(at: account, card: card, from: .sheet)
    let signed = try await sign(
      workspace, stage, token(workspace, stage), address: "https://sh0p.example/login")
    await #expect(throws: WorkspaceError.askedNoLonger) {
      try await workspace.fill(signed, shown: stage, at: account, as: UUID())
    }
    #expect(await !daemon.seen.contains { $0.path.hasSuffix("/fill") })
    #expect(await daemon.sites.typed.isEmpty)
  }

  @Test func aLostCodeIsAskedAboutWithoutTheCode() async throws {
    let (daemon, _, workspace) = try await open { $0.code = "246810" }
    let stage = try await workspace.beginSignIn(at: account, card: card, from: .sheet)
    let signed = try await sign(workspace, stage, token(workspace, stage))
    let wants = try await workspace.fill(signed, shown: stage, at: account, as: UUID())
    #expect(wants.next == .code)
    // The page still waits for this device.
    #expect(workspace.openSignIn == stage.stageId)
    let second = try await workspace.beginSignIn(at: account, card: card, from: .code)
    #expect(second.attempt == stage.attempt && second.fields == ["code"])
    await daemon.turn { $0.lostRoutes["/code"] = 1 }
    let op = UUID()
    await #expect(throws: NoWord.self) {
      try await workspace.hand("246810", as: "code", to: second, op: op)
    }
    try await eventually("back") { workspace.link.isLive }
    #expect(try await workspace.outcome(ofCode: op, in: second)?.ok == true)
    #expect(await daemon.sites.typed.filter { $0.field == "code" }.count == 1)
    let bodies = await daemon.seen.filter { $0.path.hasSuffix("/code") }.map(\.body)
    #expect(bodies.filter { String(decoding: $0, as: UTF8.self).contains("246810") }.count == 1)
  }

  /// It never arrived, and the page still waits.
  @Test func aCodeThatNeverCameIsSaidSo() async throws {
    let (_, _, workspace) = try await open { $0.code = "246810" }
    let stage = try await workspace.beginSignIn(at: account, card: card, from: .sheet)
    let signed = try await sign(workspace, stage, token(workspace, stage))
    _ = try await workspace.fill(signed, shown: stage, at: account, as: UUID())
    let second = try await workspace.beginSignIn(at: account, card: card, from: .code)
    await #expect(throws: CodeNeverCame.self) {
      try await workspace.outcome(ofCode: UUID(), in: second)
    }
  }

  @Test func theLockGivesThePageBack() async throws {
    let (daemon, device, workspace) = try await open()
    let stage = try await workspace.beginSignIn(at: account, card: card, from: .sheet)
    _ = device
    await workspace.close()
    #expect(await daemon.sites.dropped == [stage.stageId])
    #expect(workspace.openSignIn == nil)
  }

  @Test func aStageIsGivenBackOnce() async throws {
    let (daemon, _, workspace) = try await open()
    let stage = try await workspace.beginSignIn(at: account, card: card, from: .sheet)
    await workspace.dropSignIn(stage.stageId)
    await workspace.dropSignIn(stage.stageId)
    #expect(await daemon.sites.dropped == [stage.stageId])
  }

  @Test func aRefusalSaysWhyAndWhatNext() async throws {
    let (_, _, workspace) = try await open { $0.refuses = .wrongPage }
    do {
      _ = try await workspace.beginSignIn(at: account, card: card, from: .sheet)
      Issue.record("it was refused")
    } catch DaemonError.refused(let body) {
      #expect(body.signInReason == "wrong_page" && body.signInNext == .page)
    }
  }
}

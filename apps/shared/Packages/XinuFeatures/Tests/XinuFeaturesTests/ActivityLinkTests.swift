import Foundation
import SwiftUI
import Testing
import XinuCards
import XinuDemo
import XinuProtocol
import XinuStore

@testable import XinuFeatures
@testable import XinuSync

@MainActor @Suite struct ActivityLinkTests {
  private func tap(_ run: RunId, in thread: ThreadId) throws -> AppLink {
    let url = try #require(URL(string: "xinubot://thread/\(thread)/run/\(run)"))
    let link = try #require(AppLink(url))
    #expect(link.url == url)
    return link
  }

  private func talkOnly(_ thread: ThreadId) throws -> AppLink {
    let url = try #require(URL(string: "xinubot://activity/\(thread)"))
    let link = try #require(AppLink(url))
    #expect(link.url == url)
    #expect(link != .thread(thread))
    return link
  }

  @Test func aStaleOrNonwaitingActivityKeepsItsOriginWithoutNamingACard() throws {
    _ = try talkOnly("thr_1")
    for wrong in [
      "xinubot://activity/thr_", "xinubot://activity/run_1", "xinubot://activity/thr_1/card/crd_1",
      "xinubot://activity/thr_1?answer=yes", "xinubot://activity/thr_1#deny",
    ] {
      #expect(URL(string: wrong).flatMap(AppLink.init) == nil, "\(wrong)")
    }
  }

  @Test func theAddressNamesOnlyATalkAndARun() throws {
    let link = try tap("run_1", in: "thr_1")
    #expect(link != .thread("thr_1"))
    #expect(link != .card("run_1", in: "thr_1"))
    for wrong in [
      "xinubot://thread/thr_1/run", "xinubot://thread/thr_1/run/crd_1",
      "xinubot://thread/crd_1/run/run_1", "xinubot://thread/thr_1/run/run_1/approve",
      "xinubot://thread/thr_1/run/run_1?answer=yes", "xinubot://thread/thr_1/run/run_1#deny",
      "xinubot://thread/thr_1/run/run_%2F", "https://thread/thr_1/run/run_1",
    ] {
      #expect(URL(string: wrong).flatMap(AppLink.init) == nil, "\(wrong)")
    }
  }

  #if os(macOS)
    @Test func aCopyHasNoFollowerAndOnlyARealActivityCanTakeItAway() async throws {
      let (demo, _) = try await open()
      let real = try #require(await demo.daemon.threads.first { $0.archivedAt == nil })
      let bot = try #require(await demo.daemon.bots.first { $0.slug == real.bot })
      let run = await demo.daemon.id("run")
      var samples = Samples()
      samples.thread = real.id
      var card = samples.card(
        samples.approval(await demo.daemon.id("act")), id: await demo.daemon.id("crd"))
      card.runId = run
      await demo.daemon.add(card: card)
      await demo.daemon.run(run, .needsOwner, needs: .approval, in: real.id)

      let copy = FakeDaemon()
      var talk = real
      talk.id = await demo.daemon.id("thr")
      talk.asleepUntil = nil
      await copy.turn { $0.bots = [bot] }
      await copy.add(thread: talk)
      await copy.run(run, .running, in: talk.id)
      await demo.daemon.tries(on: copy)
      try await demo.client.openTryOut()
      let visit = try #require(demo.client.tryOut)
      let desk = Desk()
      let follower = RunFollower(
        isFollowing: { $0 == run },
        follow: { _ in Issue.record("Unexpected follow") },
        stop: { _ in Issue.record("Unexpected stop") })
      let window = Heard(
        AppView(client: demo.client, scanner: demo.scanner, desk: desk, extras: demo.screens)
          .environment(\.runFollower, follower))
      func shows(_ words: String) -> Bool { window.words.contains { $0.contains(words) } }
      try await eventually("the copy shows the running task") { shows("Thinking") }
      #expect(!shows("Stop following"))

      for link in [try tap(run, in: talk.id), try talkOnly(talk.id)] {
        demo.client.destination = link
        try await eventually("a talk known only in the copy is ignored") {
          demo.client.destination == nil
        }
        #expect(demo.client.tryOut === visit)
        #expect(shows("Thinking"))
        #expect(desk.stage == nil)
      }
      demo.client.destination = try tap(run, in: real.id)
      try await eventually("the real approval opens after leaving the copy") {
        demo.client.tryOut == nil && demo.client.destination == nil
          && desk.spot == .thread(real.id)
          && desk.panel == CardPanel.route(to: card.id, in: real.id)
      }
      #expect(!desk.isSigning && desk.stage?.signing == nil)
      let requests = await demo.daemon.seen
      #expect(!requests.contains { $0.path.hasSuffix("/decision") || $0.path.hasSuffix("/answer") })
    }

    /// The line is empty until the work has taken a while. It has to come then, with nothing else on the page changing.
    @Test func workThatTakesAWhileCanBeFollowed() async throws {
      let (demo, workspace) = try await open()
      let thread = try #require(await demo.daemon.threads.first { $0.archivedAt == nil })
      let id = await demo.daemon.id("run")
      await demo.daemon.run(id, .running, in: thread.id)
      try await eventually("the run is here") {
        try await workspace.store.thread(thread.id, limit: 1).run?.id == id
      }
      let run = try #require(try await workspace.store.thread(thread.id, limit: 1).run)
      let follower = RunFollower(isFollowing: { _ in false }, follow: { _ in }, stop: { _ in })
      func page(_ long: TimeInterval) -> PageWindow {
        PageWindow(
          FollowLine(run: run, thread: thread, long: long).environment(\.runFollower, follower))
      }
      let short = page(3_600)
      let long = page(0)
      try await eventually("the button comes") { long.find("run.follow") != nil }
      #expect(short.find("run.follow") == nil)
    }

    /// Drive the same destination that onOpenURL sets, including a cold roster after unlock.
    @Test func onlyTheFollowedRunsCardOpensAfterUnlock() async throws {
      let (demo, _) = try await open()
      let threads = await demo.daemon.threads.filter { $0.archivedAt == nil }
      let thread = try #require(threads.first?.id)
      let other = try #require(threads.dropFirst().first?.id)
      var samples = Samples()
      samples.thread = thread
      let first = await demo.daemon.id("run")
      let second = await demo.daemon.id("run")
      let action = await demo.daemon.id("act")
      var earlier = samples.card(
        samples.approval(action, expiresIn: 10), id: await demo.daemon.id("crd"))
      earlier.runId = first
      var target = samples.card(
        samples.approval(await demo.daemon.id("act")), id: await demo.daemon.id("crd"))
      target.runId = second
      await demo.daemon.add(card: earlier)
      await demo.daemon.add(card: target)
      await demo.daemon.run(second, .needsOwner, needs: .approval, in: thread)
      await demo.client.take(.locked)
      let desk = Desk()
      let link = try tap(second, in: thread)
      demo.client.destination = link
      let window = Heard(
        AppView(client: demo.client, scanner: demo.scanner, desk: desk, extras: demo.screens))
      defer { withExtendedLifetime(window) {} }
      #expect(desk.stage == nil && demo.client.destination == link)
      await demo.client.unlock()
      try await eventually("the second approval opens over its own talk") {
        desk.spot == .thread(thread) && desk.panel == CardPanel.route(to: target.id, in: thread)
      }
      #expect(desk.stage?.signing == nil && !desk.isSigning)
      #expect(demo.client.destination == nil)

      demo.client.destination = try tap(second, in: await demo.daemon.id("thr"))
      try await eventually("a missing talk is ignored") { demo.client.destination == nil }
      #expect(desk.spot == .thread(thread))
      #expect(desk.panel == CardPanel.route(to: target.id, in: thread))

      func expectTalk(_ run: RunId, in talk: ThreadId) async throws {
        desk.go(.inbox)
        demo.client.destination = try tap(run, in: talk)
        try await eventually("the tap opens only this talk") {
          demo.client.destination == nil && desk.spot == .thread(talk)
        }
        #expect(desk.panel == nil && desk.stage?.signing == nil)
      }

      try await expectTalk(second, in: other)
      try await expectTalk(await demo.daemon.id("run"), in: thread)
      var question = samples.card(Samples.question, id: await demo.daemon.id("crd"))
      question.runId = second
      await demo.daemon.add(card: question)
      try await eventually("two requests in the same run are ambiguous") {
        desk.roster?.needs.count { $0.runId == second } == 2
      }
      try await expectTalk(second, in: thread)
      await demo.daemon.update(question.id) { $0.state = .resolved }
      await demo.daemon.run(second, .cancelled, in: thread)
      try await eventually("the run stopped before the approval was withdrawn") {
        desk.roster?.threads[thread]?.run?.state == .cancelled
          && desk.roster?.needs.count { $0.runId == second } == 1
      }
      try await expectTalk(second, in: thread)
      await demo.daemon.update(target.id) { $0.state = .resolved }
      try await eventually("the first approval still waits alone") {
        let waiting = desk.roster?.needs.filter { $0.runId == first || $0.runId == second }
        return waiting?.map(\.id) == [earlier.id]
      }
      try await expectTalk(second, in: thread)
      let expired = samples.approval(action, expiresIn: -1)
      await demo.daemon.run(first, .needsOwner, needs: .approval, in: thread)
      await demo.daemon.update(earlier.id) { $0.body = expired }
      try await eventually("the deadline passed before the status changed") {
        desk.roster?.threads[thread]?.run?.id == first
          && desk.roster?.needs.first { $0.id == earlier.id }?.body == expired
      }
      try await expectTalk(first, in: thread)
      let requests = await demo.daemon.seen
      #expect(!requests.contains { $0.path.hasSuffix("/decision") || $0.path.hasSuffix("/answer") })
    }

    @Test func anotherActiveRunCannotHideWhatHappenedToTheFollowedRun() async throws {
      let (demo, _) = try await open()
      let thread = try #require(await demo.daemon.threads.first { $0.archivedAt == nil }?.id)
      let followed = await demo.daemon.id("run")
      let other = await demo.daemon.id("run")
      var samples = Samples()
      samples.thread = thread
      let action = await demo.daemon.id("act")
      var card = samples.card(samples.approval(action), id: await demo.daemon.id("crd"))
      card.runId = followed
      await demo.daemon.add(card: card)
      let desk = Desk()
      let window = Heard(
        AppView(client: demo.client, scanner: demo.scanner, desk: desk, extras: demo.screens))
      defer { withExtendedLifetime(window) {} }
      let link = try tap(followed, in: thread)

      // The later event on the other run proves that the roster has seen each change to the first.
      func showOther(_ marker: String) async throws {
        await demo.daemon.run(other, .running, reason: marker, in: thread)
        try await eventually("the other run is shown while the original card is open") {
          let shown = desk.roster?.threads[thread]?.run
          return shown?.id == other && shown?.reason == marker
            && desk.roster?.needs.contains { $0.id == card.id } == true
        }
      }

      func expectTalk(_ link: AppLink, _ reason: Comment) async throws {
        desk.go(.inbox)
        demo.client.destination = link
        try await eventually("only the talk opens") {
          demo.client.destination == nil && desk.spot == .thread(thread)
        }
        #expect(desk.panel == nil && desk.stage?.opened == nil, reason)
        #expect(!desk.isSigning && desk.stage?.signing == nil)
      }

      try await showOther("missing")
      try await expectTalk(link, "a card alone does not prove the run is waiting")
      await demo.daemon.run(followed, .needsOwner, needs: .question, in: thread)
      try await showOther("waiting for an answer")
      try await expectTalk(link, "the run now needs a different kind of answer")
      await demo.daemon.run(followed, .needsOwner, needs: .approval, in: thread)
      await demo.daemon.update(card.id) { $0.body = Samples.question }
      try await showOther("only a question")
      try await expectTalk(link, "a question is not an approval")
      let approval = card.body
      await demo.daemon.update(card.id) { $0.body = approval }
      try await showOther("waiting")
      demo.client.destination = link
      try await eventually("a waiting run need not be the one in the summary") {
        desk.panel == CardPanel.route(to: card.id, in: thread)
      }
      await demo.daemon.run(followed, .cancelled, in: thread)
      try await showOther("cancelled")
      try await expectTalk(link, "the followed run was cancelled behind another active run")

      let replacement = await demo.daemon.id("run")
      let proposal = await demo.daemon.id("act")
      var next = samples.card(samples.approval(proposal), id: await demo.daemon.id("crd"))
      next.runId = replacement
      await demo.daemon.add(card: next)
      await demo.daemon.run(replacement, .needsOwner, needs: .approval, in: thread)
      await demo.daemon.append(
        .actionState(ActionStateChanged(actionId: proposal, state: .superseded)), in: thread)
      try await showOther("superseded")
      try await expectTalk(tap(replacement, in: thread), "a superseded proposal stays closed")
      let requests = await demo.daemon.seen
      #expect(!requests.contains { $0.path.hasSuffix("/decision") || $0.path.hasSuffix("/answer") })
    }

    @Test func talkOnlyTapsWaitForUnlockAndLeaveAMissingTalkAlone() async throws {
      let (demo, _) = try await open()
      let thread = try #require(await demo.daemon.threads.first { $0.archivedAt == nil }?.id)
      let run = await demo.daemon.id("run")
      var samples = Samples()
      samples.thread = thread
      var card = samples.card(
        samples.approval(await demo.daemon.id("act")), id: await demo.daemon.id("crd"))
      card.runId = run
      await demo.daemon.add(card: card)
      await demo.daemon.run(run, .needsOwner, needs: .approval, in: thread)
      await demo.daemon.run(await demo.daemon.id("run"), .running, in: thread)
      await demo.client.take(.locked)
      let link = try talkOnly(thread)
      demo.client.destination = link
      let desk = Desk()
      desk.go(.inbox)
      let window = Heard(
        AppView(client: demo.client, scanner: demo.scanner, desk: desk, extras: demo.screens))
      defer { withExtendedLifetime(window) {} }
      #expect(desk.stage == nil && demo.client.destination == link)
      await demo.client.unlock()
      try await eventually("the stale activity opens only its known talk") {
        demo.client.destination == nil && desk.spot == .thread(thread)
      }
      #expect(desk.panel == nil && desk.stage?.opened == nil)

      let panel = CardPanel.route(to: card.id, in: thread)
      desk.open(card: card.id, in: thread)
      demo.client.destination = try talkOnly(await demo.daemon.id("thr"))
      try await eventually("the missing talk is consumed") { demo.client.destination == nil }
      #expect(desk.spot == .thread(thread) && desk.panel == panel)
      demo.client.destination = link
      try await eventually("even in the same talk a stale tap leaves no card selected") {
        demo.client.destination == nil && desk.panel == nil
      }
      #expect(desk.spot == .thread(thread) && !desk.isSigning && desk.stage?.signing == nil)
      let requests = await demo.daemon.seen
      #expect(!requests.contains { $0.path.hasSuffix("/decision") || $0.path.hasSuffix("/answer") })
    }
  #endif
}

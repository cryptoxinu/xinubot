import Testing
import XinuProtocol

@testable import XinuSync

/// No event names the day, so whatever can change a row of it counts, and nothing that comes all the time.
@MainActor @Suite("phone.today") struct NewsTests {
  private func event(_ payload: EventFrame.Payload) -> EventFrame {
    EventFrame(seq: 1, threadId: nil, tseq: nil, at: 1, payload: payload)
  }

  @Test func theDayIsReadAgainForWhatCanStandInIt() {
    let news = News()
    let changed = AutomationChanged(bot: "poppy", slug: "r-1", version: 1, enabled: true, holds: [])
    let inbox = InboxChanged(counts: [:], badge: 0)
    news.take([event(.automationChanged(changed)), event(.inboxChanged(inbox))])
    #expect(news.today == 1, "all that comes together is one word")
    let purge = PurgeApplied(n: 1, tombstoneId: "tmb_1", refs: [], seqs: [])
    news.take([event(.purgeApplied(purge))])
    #expect(news.today == 2)
    let step = StepProgress(runId: "run_1", tool: "mail", summary: "x")
    news.take([event(.stepProgress(step))])
    #expect(news.today == 2)
  }
}

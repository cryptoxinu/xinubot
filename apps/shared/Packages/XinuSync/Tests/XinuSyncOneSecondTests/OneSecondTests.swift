import Foundation
import Testing
import XinuPlatform
import XinuProtocol
import XinuStore

@testable import XinuSync

/// What one device does is on the other one within a second. Here the time itself is measured, so these tests have a
/// target of their own: that is a process of its own, which runs when no other test does. Beside three hundred others
/// they measured the machine.
@MainActor @Suite(.serialized) struct OneSecondTests: TwoClients {
  let daemon = FakeDaemon()

  // MARK: Notices (rule 28)

  enum Ending: CaseIterable, Sendable { case seen, answered, dismissed }

  /// What was seen, answered or put away on the phone stands on the Mac no longer than a second.
  @Test(arguments: Ending.allCases) func aNoticeGoesOnTheOtherDevice(_ end: Ending) async throws {
    let notice = card(.notice(NoticeCard(code: "sample", text: "Done", actions: [])))
    let (mac, phone) = try await both(end == .dismissed ? notice : question)
    let there = mac.device.notifier
    there.show(Notice(id: "crd_1", title: "", body: ""))
    there.show(Notice(id: "crd_2", title: "", body: ""))
    try await eventually("one waits") { there.state.withLock { $0.badge } == 1 }
    let clock = ContinuousClock()
    let start = clock.now
    switch end {
    case .seen: #expect(await phone.workspace.seen(question))
    case .answered: try await answer(phone, ["option": .string("Mon")])
    case .dismissed: try await answer(phone, ["action": .string("dismiss")])
    }
    let left = end == .seen ? 1 : 0
    try await eventually("it is gone, and the number is right") {
      there.delivered() == ["crd_2"] && there.state.withLock { $0.badge } == left
    }
    #expect(clock.now - start < .seconds(1))
    for one in [mac, phone] { await one.workspace.close() }
  }

  // MARK: In step

  /// When the first look at a talk held an event.
  @MainActor private final class Looks {
    var all: [(seq: Int, at: Millis)] = []
    func first(with seq: Int) -> Millis? { all.first { $0.seq >= seq }?.at }
  }

  /// `OneSecond`: 200 changes each way while bots write in three other talks. 95 in 100 are there within a second.
  @Test func aChangeIsOnTheOtherDeviceWithinASecond() async throws {
    let (mac, phone) = try await both(question)
    let talks = (2...4).map { "thr_01JZ000000000000000000000\($0)" }
    for id in talks { await daemon.add(thread: plainThread(id)) }
    let writing = Task { [daemon] in
      while !Task.isCancelled {
        for id in talks {
          let words = MessageDelta(messageId: "msg_\(id)", blockIndex: 0, text: "Some more words. ")
          await daemon.say(LiveFrame(threadId: id, payload: .messageDelta(words)))
        }
        try? await Task.sleep(for: .milliseconds(20))
      }
    }
    let looks = [Looks(), Looks()]
    let looking = zip([mac, phone], looks).map { side, looks in
      Task {
        for await content in side.store.observeThread(thread, limit: 5) {
          if let seq = content.lastSeq { looks.all.append((seq, Date().millis)) }
        }
      }
    }
    defer { for task in [writing] + looking { task.cancel() } }
    for n in 0..<200 {
      for (name, side) in [("mac", mac), ("phone", phone)] {
        try await side.workspace.say("\(name) \(n)")
        // As fast as they go out, and never more than fit.
        while try await side.store.outbox().count > 20 {
          try await Task.sleep(for: .milliseconds(2))
        }
      }
    }
    try await eventually("all is said") { await daemon.messages.count == 400 }
    let last = try #require(await daemon.log.last { $0.threadId == thread }?.seq)
    try await eventually("both have the last") { looks.allSatisfy { $0.first(with: last) != nil } }
    var late: [Millis] = []
    for event in await daemon.log {
      guard case .messageCreated(let made) = event.payload else { continue }
      let other = made.message.deviceId == mac.workspace.deviceId ? looks[1] : looks[0]
      late.append(try #require(other.first(with: event.seq)) - event.at)
    }
    late.sort()
    #expect(late.count == 400)
    #expect(late[late.count * 95 / 100 - 1] <= 1000, "the slowest took \(late.suffix(5)) ms")
    for one in [mac, phone] {
      let texts = try await one.workspace.texts(of: .owner)
      #expect(texts.filter { $0.hasPrefix("mac") } == (0..<200).map { "mac \($0)" })
      #expect(texts.filter { $0.hasPrefix("phone") } == (0..<200).map { "phone \($0)" })
      await one.workspace.close()
    }
  }
}

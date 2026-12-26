import Testing
import XinuProtocol
import XinuStore

@testable import XinuDemo

/// The UI tests judge a talk by these numbers alone, so they must be able to say that something is wrong.
@Suite struct DemoFactsTests {
  private static let talk = "thr_1"

  private func said(_ number: Int, by role: MessageRecord.Role = .owner) -> MessageRecord {
    MessageRecord(
      id: "msg_\(role.rawValue)_\(number)", threadId: Self.talk, role: role,
      source: role == .owner ? .owner : .bot,
      blocks: [
        .text(TextBlock(text: role == .owner ? "message \(number)" : "Noted: message \(number)"))
      ],
      origin: role == .owner ? .owner : .agent, createdAt: number)
  }

  private func compare(_ messages: [MessageRecord], shown: [MessageRecord]) async
    -> DemoFacts.Compared
  {
    await DemoFacts.compare(messages, [Self.talk]) { _ in
      var content = ThreadContent()
      content.messages = shown
      return content
    }
  }

  @Test func aWholeTalkHasAllOfItInOrder() async {
    let all = [said(1), said(1, by: .bot), said(2), said(2, by: .bot), said(3)]
    #expect(await compare(all, shown: all) == .init(missing: 0, doubled: 0, ordered: 3))
  }

  @Test func twoThatChangedPlacesAreSeen() async {
    let all = [said(1), said(2), said(3), said(4)]
    let shown = [all[0], all[2], all[1], all[3]]
    #expect(await compare(all, shown: shown) == .init(missing: 0, doubled: 0, ordered: 1))
  }

  @Test func whatIsLackingOrThereTwiceIsCounted() async {
    let all = [said(1), said(2), said(3)]
    #expect(await compare(all, shown: [all[0], all[2]]).missing == 1)
    #expect(await compare(all, shown: all + [all[2]]).doubled == 1)
  }

  @Test func aTalkThatCannotBeReadIsNotWhole() async {
    struct Unreadable: Error {}
    for messages in [[said(1), said(2)], []] {
      let found = await DemoFacts.compare(messages, [Self.talk]) { _ in throw Unreadable() }
      #expect(found == .init(missing: max(1, messages.count), doubled: 0, ordered: 0))
    }
  }
}

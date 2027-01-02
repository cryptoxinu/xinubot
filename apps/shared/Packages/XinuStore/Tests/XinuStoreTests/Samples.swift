import Foundation
import XinuProtocol

@testable import XinuStore

let thread = "thr_01JZ0000000000000000000001"
let otherThread = "thr_01JZ0000000000000000000002"
let proof = Proof(keyId: "key", sig: "sig")

func ulid(_ prefix: String, _ n: Int) -> String {
  let digits = String(n)
  return "\(prefix)_01JZ" + String(repeating: "0", count: 22 - digits.count) + digits
}

func message(
  _ n: Int, _ text: String, in id: String = thread, role: MessageRecord.Role = .bot,
  op: String? = nil
) -> MessageRecord {
  MessageRecord(
    id: ulid("msg", n), threadId: id, role: role, source: role == .owner ? .owner : .bot,
    blocks: [.text(TextBlock(text: text))], clientOpId: op, origin: .agent, createdAt: n)
}

func event(_ seq: Int, _ payload: EventFrame.Payload, in id: String? = thread) -> EventFrame {
  EventFrame(seq: seq, threadId: id, tseq: nil, at: seq, payload: payload)
}

func said(_ seq: Int, _ text: String = "Hello", in id: String = thread) -> EventFrame {
  event(seq, .messageCreated(MessageCreated(message: message(seq, text, in: id))), in: id)
}

func threadRecord(_ id: String = thread, title: String = "Plans") -> ThreadRecord {
  ThreadRecord(
    id: id, bot: "sage", space: "personal", title: title, sessionNo: 1,
    labels: Labels(spaces: [], private: false, untrusted: false, privateSources: []), createdAt: 1)
}

func keptView(
  _ n: Int, _ name: String = "Trains", in id: String = thread, changedAt: Int = 1
) -> KeptView {
  KeptView(
    id: ulid("vw", n), bot: "sage", space: "personal", threadId: id, cardId: ulid("crd", n),
    name: name, title: "Trains", rev: 1, keptAt: 1, changedAt: changedAt,
    places: ViewPlaces(pin: false, home: false, widget: false))
}

func snapshot(
  epoch: Int = 1, seq: Int = 0, ledgerN: Int = 0, missed: [MissedEntry] = [],
  threads: [ThreadRecord] = [threadRecord()], messages: [MessageRecord] = [],
  cards: [CardRecord] = [], runs: [SnapshotRun] = [], state: [OwnerStateEntry] = [],
  paused: Bool? = nil
) -> Snapshot {
  Snapshot(
    epoch: epoch, seq: seq, stateSeq: 0, ledgerN: ledgerN, missed: missed, nextExpectedAt: .null,
    paused: paused, threads: threads, messages: messages, bots: [],
    inbox: InboxChanged(counts: [:], badge: 0), cards: cards, runs: runs, state: state,
    next: .null)
}

func unsent(_ text: String) -> UnsentText { UnsentText(text: text, ranges: [], attachments: []) }

func unsentEntry(
  _ text: String?, rev: Int, stateSeq: Int = 1, from device: DeviceId = "dev_2"
) -> OwnerStateEntry {
  let value: JSONValue =
    text.map {
      .object(["text": .string($0), "ranges": .array([]), "attachments": .array([])])
    } ?? .null
  return OwnerStateEntry(
    key: "unsent:\(thread)", rev: rev, stateSeq: stateSeq, deviceId: device, at: 1, value: value)
}

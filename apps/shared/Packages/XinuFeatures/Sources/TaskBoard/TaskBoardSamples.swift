#if DEBUG
  import Foundation
  import XinuProtocol

  /// Invented tasks that one bot gave to another: one of each state.
  extension Samples {
    static func boardTask(
      _ id: TaskId, _ title: String, _ state: TaskState, now: Date = .now
    ) -> TaskRecord {
      TaskRecord(
        id: id, space: "personal", title: title,
        body: state == .claimed ? ["budgetMicro": .integer(500_000)] : [:], state: state,
        origin: .agent, mode: .readOnly, fromBot: "poppy", toBot: "atlas",
        claimedBy: state == .claimed ? "run_1" : nil,
        leaseUntil: state == .claimed ? (now + 600).millis : nil,
        threadId: state == .open ? nil : "thr_shop", createdAt: (now - 1800).millis,
        spent: state == .open
          ? nil : TaskSpent(costMicro: 120_000, estimated: state == .cancelled ? true : nil))
    }

    static func board(now: Date = .now) -> [TaskRecord] {
      [
        boardTask("tsk_1", "Compare the prices of three lamps", .claimed, now: now),
        boardTask("tsk_2", "Find a train that arrives by noon", .open, now: now),
        boardTask("tsk_3", "Read the minutes of the garden club", .done, now: now),
        boardTask("tsk_4", "Look for the old invoice", .cancelled, now: now),
      ]
    }
  }
#endif

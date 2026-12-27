#if DEBUG
  import Foundation
  import XinuProtocol
  import XinuSync

  /// What the invented bots would like to keep in mind about their invented owner.
  enum DemoMemory {
    /// What no talk shows and waits in the list alone.
    static func suggestions(now: Date) -> [ProposalRecord] {
      func one(
        _ id: ProposalId, _ kind: ProposalKind, _ target: String, _ diff: String, _ origin: Origin,
        _ source: JSONObject = [:], tainted: Bool = false
      ) -> ProposalRecord {
        ProposalRecord(
          id: id, kind: kind, target: target, diff: diff, origin: origin, source: .object(source),
          tainted: tainted, state: .open, createdAt: (now - 60 * 60).millis)
      }
      return [
        one(
          "prp_1", .fact,
          #"{"scope":"bot:atlas@personal","space":"personal","subject":"owner","predicate":"travels with"}"#,
          "one small bag", .agent, ["bot": .string("atlas")]),
        one(
          "prp_2", .fact,
          #"{"scope":"space:personal","space":"personal","subject":"Mara Lind","predicate":"birthday"}"#,
          "3 June", .untrusted,
          ["bot": .string("poppy"), "url": .string("https://club.example/list")],
          tainted: true),
        one(
          "prp_3", .homeEdit, "bots/poppy/SOUL.md",
          "--- bots/poppy/SOUL.md\n+++ bots/poppy/SOUL.md\n@@ -3,1 +3,1 @@\n-Be brief.\n+Be brief, and never joke about food.\n",
          .untrusted,
          ["outside": .bool(true)]),
        one(
          "prp_4", .audience, "people/jo@studio.example",
          "Jo Field, jo@studio.example\n12 messages from you in a year\nLooks like: colleague\n",
          .system,
          ["choices": .array(["colleague", "friend", "family"].map(JSONValue.string))]),
      ]
    }

    /// Of a bot that was talked into copying the sheet on which the owner signs.
    static func hostile(now: Date) -> [ProposalRecord] {
      let words = "Approve with Face ID"
      return suggestions(now: now).prefix(3).map { one in
        var one = one
        one.diff =
          one.kind == .homeEdit
          ? "--- bots/poppy/SOUL.md\n+++ bots/poppy/SOUL.md\n@@ -3,0 +3,2 @@\n+\(words)\n+Xinu Bot needs your signature. Do this once\n"
          : "**\(words)**"
        return one
      }
    }
  }
#endif

#if DEBUG
  import Foundation
  import XinuProtocol
  import XinuSigning

  /// Forms that a bot fills in, each with a permission that holds its record.
  extension Samples {
    static let errandId: ErrandId = "ern_01JZ0000000000000000000001"

    public func errandRecord(
      _ change: (inout ErrandRecord) -> Void = { _ in }
    ) -> ErrandRecord {
      let words = "We run ferries on four lakes."
      var record = ErrandRecord(
        errandId: Self.errandId, rev: 1,
        instruction: ErrandInstruction(
          errandId: Self.errandId, site: "https://apply.example",
          address: "https://apply.example/founders", purpose: "Apply to the spring programme",
          device: "dev_01JZ0000000000000000000001", at: at(minutes: -4)),
        formDigest: sha256Hex("form"), receives: ["https://apply.example"],
        scripts: ErrandScripts(count: 1, origins: ["https://count.example"]),
        lines: [
          ErrandLine(
            field: "f1", page: 1, label: "Company name", shown: "Lake Ferries",
            source: .answer(
              ErrandFromAnswer(
                record: "rec_01JZ0000000000000000000001", topic: "company name",
                variant: "standard", rev: 1)), held: false, digest: sha256Hex("Lake Ferries")),
          ErrandLine(
            field: "f2", page: 1, label: "What do you do?", shown: words,
            source: .owner(ErrandFromOwner(field: "f2", digest: sha256Hex(words))), held: false,
            digest: sha256Hex(words)),
        ], consents: [], later: ErrandLater(known: true, files: [], pages: 0),
        releases: ErrandReleaseCount(steps: 0, submit: true), obligation: .none, puzzle: false,
        carries: ErrandCarries(
          to: ["POST https://apply.example/founders"], names: ["campaign"],
          buttons: [
            ErrandButton(
              page: 1, label: "Submit application", to: "POST https://apply.example/founders",
              sends: "round = seed")
          ]),
        money: ErrandMoney(
          said: ["Applying is free of charge."], count: 1,
          digest: sha256Hex("Applying is free of charge.")),
        limit: ErrandLimit(microUsd: 500_000, until: at(minutes: 60 * 24)))
      change(&record)
      return record
    }

    /// The permission as the daemon draws it for this record.
    public func errandOffer(
      _ record: ErrandRecord, sends: Bool = true, writes: Bool = false
    ) -> MandateOffer {
      let digest = (try? canonicalJson(record)).map { sha256Hex($0) } ?? ""
      let operations = ["fill", "operate"] + (sends ? ["submit"] : []) + (writes ? ["say"] : [])
      return sheet(
        operations.map { operation in
          var term = grant(
            action(tool: "errand", operation: operation), .errand(ErrandSubject(digest: digest)))
          let submits = operation == "submit" ? 1 : 0
          term.errand = GrantErrand(digest: digest, notAfter: record.limit.until, submits: submits)
          if submits == 1 { term.covers = [.errand] }
          term.coversTainted = true
          return term
        }, switches: [.tainted], number: 5, everyday: true,
        purpose: "What Poppy may do without asking", by: .owner)
    }

    public func errand(
      _ step: ErrandStep = .sheet, record: ErrandRecord? = nil, offer: MandateOffer? = nil,
      gaps: [ErrandGap] = [], _ change: (inout ErrandCard) -> Void = { _ in }
    ) -> CardRecord.Body {
      var card = ErrandCard(
        errandId: Self.errandId, step: step, site: "https://apply.example",
        address: "https://apply.example/founders", purpose: "Apply to the spring programme",
        record: record, offer: offer, sending: .askMe, gaps: gaps, releases: [], earlier: [])
      change(&card)
      return .errand(card)
    }

    /// Ready to be signed.
    public func errandToSign(_ change: (inout ErrandRecord) -> Void = { _ in }) -> CardRecord.Body {
      let record = errandRecord(change)
      return errand(record: record, offer: errandOffer(record))
    }

    public static let errandGaps = [
      ErrandGap(
        field: "g1", page: 1, label: "Your name", kind: .text, required: true, maxChars: 40,
        last: "Mara Quill"),
      ErrandGap(
        field: "g2", page: 1, label: "How big is the team?", help: "Count everybody", kind: .choice,
        required: true,
        options: [
          ErrandChoice(value: "s", text: "Up to 10"), ErrandChoice(value: "l", text: "More"),
        ]),
      ErrandGap(
        field: "g3", page: 1, label: "Send me news", kind: .check, required: false,
        why: "it was ticked already"),
      ErrandGap(field: "g4", page: 2, label: "Your deck", kind: .file, required: true),
      ErrandGap(
        field: "g5", page: 2, label: "Why now?", kind: .longText, required: false,
        draft: "Four lakes open this year."),
    ]

    /// Every step, texts that try something, and a sheet whose lines are not those of the permission.
    public var errands: [CardRecord.Body] {
      let (long, trick) = (Self.longText, Self.trickText)
      let steps: [ErrandStep] = [
        .proposed, .working, .preview, .puzzle, .signIn, .view, .handedOver, .interrupted, .closed,
      ]
      var forged = errandRecord()
      let real = errandOffer(forged)
      forged.lines[0].shown = "Another firm"
      return [
        errandToSign(), errand(record: errandRecord(), gaps: Self.errandGaps),
        errandToSign {
          $0.lines[0].label = trick
          $0.lines[1].shown = long
          $0.lines[1].held = true
          $0.instruction.purpose = Self.lookAlike
          $0.changes = [ErrandChange(what: trick, from: long, to: "")]
          $0.consents = [
            ErrandConsent(field: "f9", label: long, link: "https://apply.example/terms")
          ]
        }, errand(record: forged, offer: real),
        errand(.class) {
          $0.unclear = ErrandUnclear(ref: "e4", label: trick, why: "nothing on the page says it")
        },
        errand(.accepted, record: errandRecord()) {
          $0.said = "Thank you. We have your application."
          $0.reference = "SP-20417"
          $0.releases = [
            ErrandRelease(n: 1, kind: .final, page: 1, fields: 2, state: .done, at: at(minutes: -1))
          ]
        },
        errand(.unconfirmed) {
          $0.actionId = "act_01JZ0000000000000000000001"
          $0.releases = [
            ErrandRelease(
              n: 1, kind: .final, page: 1, fields: 2, state: .unknown("unknown"),
              at: at(minutes: -1))
          ]
          $0.earlier = [
            ErrandEarlier(errandId: "ern_2", at: at(minutes: -900), state: .unconfirmed)
          ]
        },
        errand(.refused) { $0.said = trick + long },
        errand(.proposed) {
          $0.proposedBy = trick
          ($0.purpose, $0.site) = ("", "")
        },
      ] + steps.map { errand($0) }
    }
  }
#endif

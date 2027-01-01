#if DEBUG
  import XinuCardsTesting
  import Look
  import Foundation
  import XinuProtocol
  import XinuSigning
  import XinuSync
  import XinuVerify

  /// Invented cards of every kind, for the harness, the demo and the UI tests. No name or address in here is real.
  public struct Samples: Sendable {
    public let now: Date
    public var thread: ThreadId = "thr_01JZ0000000000000000000001"
    public var epoch = 1
    /// The run that asks for the approvals.
    public static let run: RunId = "run_01JZ0000000000000000000001"

    public init(now: Date = SampleTime.now()) { self.now = now }

    public func at(minutes: Double) -> Millis { (now + minutes * 60).millis }

    public func card(
      _ body: CardRecord.Body, id: CardId = "crd_01JZ0000000000000000000001",
      state: CardState = .open, by creator: CardFields.CreatedBy? = nil, fallback: String? = nil
    ) -> CardRecord {
      let kind = CardRecord(
        id: id, threadId: thread, state: state, createdBy: .bot, body: body
      ).kind
      let fromBot = [
        "text", "question", "file", "progress", "table", "trip", "view", "digest", "files",
        "screen_help", "secret_form", "redact_review", "file_handoff", "document",
      ]
      .contains(kind)
      return CardRecord(
        id: id, threadId: thread, runId: kind == "approval" ? Self.run : nil, state: state,
        createdBy: creator ?? (fromBot ? .bot : .engine), fallback: fallback, body: body)
    }

    // MARK: From a bot

    public static let longText = String(
      repeating: "The quay is open until late, and the last boat goes at half past nine. ",
      count: 16)
    /// More parts than a talk shows of one card.
    public static let manyParts = (1...9).map { "Stop \($0): the boat waits ten minutes." }
      .joined(separator: "\n\n")
    /// Marks that reverse the reading order, stand nowhere, or look like another letter.
    public static let trickText =
      "Pay \u{202E}000,1\u{202C} to p\u{0430}yments\u{200B} \u{2066}now\u{2069}\u{E0041}"

    public static func text(_ markdown: String) -> CardRecord.Body {
      .text(TextCard(markdown: markdown))
    }

    /// A text that the owner may keep in Notes.
    public static let forNotes = CardRecord.Body.text(
      TextCard(
        markdown: "**Packing list**\n\n- Tent and pegs\n- Stove, two gas cans\n- Rain jackets",
        saveIn: .notes))

    /// What the house did, with what it left alone.
    public static func house(until: Millis, ask: HouseAsk? = nil) -> CardRecord.Body {
      let parts = [
        (3, "Big lamp", "Living room"), (4, "Shelf strip", "Living room"),
        (7, "Counter lights", "Kitchen"),
      ].map { number, name, room in
        HouseCardPart(
          id: housePart(number), name: name, kind: .light, icon: "light", room: room,
          state: HouseSetting(ability: .power, value: .string(ask == nil ? "off" : "on")))
      }
      return .house(
        HouseCard(
          line: ask == nil
            ? "Turned off 3 lights. Left on: Hall light, as you said, and Fish tank, which you marked “leave alone”. The door stays locked."
            : ask?.kind == .which ? "Which light should turn off?" : "Turn off 3 lights?",
          parts: parts,
          undo: ask == nil
            ? HouseUndo(
              until: until,
              before: parts.map {
                HouseBefore(part: $0.id, ability: .power, value: .string("on"))
              }) : nil, ask: ask))
    }
    public static let askWhich = HouseAsk(
      kind: .which, parts: [housePart(3), housePart(4)],
      set: [HouseSetting(ability: .power, value: .string("off"))])
    public static let askDo = HouseAsk(
      kind: .do, parts: [housePart(3), housePart(4), housePart(7)],
      set: [HouseSetting(ability: .power, value: .string("off"))])
    /// What a bot may not do by itself: the owner signs it on the card.
    public static func opening(
      _ name: String = "Front door", _ kind: HouseKind = .lock, icon: String = "lock",
      now: HouseSetting = HouseSetting(ability: .lock, value: .string("locked")),
      to setting: HouseSetting = HouseSetting(ability: .lock, value: .string("unlocked")),
      line: String = "Unlock the front door?", ordered: Bool? = nil
    ) -> CardRecord.Body {
      .house(
        HouseCard(
          line: line,
          parts: [
            HouseCardPart(
              id: housePart(2), name: name, kind: kind, icon: icon, room: "Hall", state: now)
          ], ask: HouseAsk(kind: .sign, parts: [housePart(2)], set: [setting], ordered: ordered)))
    }
    /// The thing with this number in `SampleHouse.design`.
    public static func housePart(_ number: Int) -> PartId {
      "prt_01JZ000000000000000000000\(number)"
    }

    public static let question = CardRecord.Body.question(
      QuestionCard(
        prompt: "Which train should I look at for Friday?",
        options: ["The one at 8:12, direct", "The one at 9:40, one change", "Neither"],
        allowFreeText: true))

    /// Two leases and a place that could not be reached. `name` is one that a stranger may have given.
    public static func files(
      name: String = "Lease Harbour Street.pdf", place: String = "Your mail, from Ana Reyes",
      waits: Bool = true, chosen: String? = nil, problem: String? = nil, isEmpty: Bool = false
    ) -> CardRecord.Body {
      let lease = FileCandidate(
        id: "1-1", name: name, kind: .pdf, changedAt: 1_778_000_000_000, size: 482_113,
        place: place, why: [.name, .date],
        versions: [
          FileVersion(
            id: "1-1-1", name: "Lease Harbour Street (2).pdf", changedAt: 1_777_000_000_000,
            size: 480_002, place: "Your chats, The flat")
        ])
      let plan = FileCandidate(
        id: "1-2", name: "Harbour flat plan.png", kind: .picture, changedAt: 0, size: 0,
        place: "Your cloud files, Flat", why: [.content], sharedBy: "Ana Reyes",
        notDownloaded: true, versions: [])
      return .files(
        FilesCard(
          findId: "fpk_01JZ0000000000000000000000", request: "the lease from last spring",
          for: waits ? .work : .chat, candidates: isEmpty ? [] : [lease, plan],
          more: isEmpty ? 0 : 2,
          looked: [
            LookedPlace(label: "Your chats", state: .searched, found: 1),
            LookedPlace(label: "Your mail", state: .searched, found: isEmpty ? 0 : 1),
            LookedPlace(label: "Your cloud files", state: .timedOut, found: 0),
            LookedPlace(label: "Your space Work", state: .otherSpace, found: 0),
          ], waits: waits && !isEmpty ? true : nil, chosen: chosen, problem: problem))
    }

    public static let secretForm = CardRecord.Body.secretForm(
      SecretFormCard(
        itemKind: .login,
        fields: [
          VaultFieldShown(name: "user", secret: false),
          VaultFieldShown(name: "password", secret: true),
        ], why: "To sign in at rail.example for the Sunday train.", bot: "poppy"))
    public static let outsideForm = CardRecord.Body.secretForm(
      SecretFormCard(
        itemKind: .code, fields: [VaultFieldShown(name: "code", secret: true)],
        why: "For the gate at the cabin.", bot: "poppy", outside: true))

    /// Claude Code waits in the bot's own Mac for the code of its page.
    public static func onceForm(given: Bool? = nil) -> CardRecord.Body {
      .secretForm(
        SecretFormCard(
          itemKind: .code, fields: [VaultFieldShown(name: "code", secret: true)],
          why: "To sign Claude Code in to your plan, in the bot's own Mac.", bot: "poppy",
          once: "Claude", given: given))
    }
    /// A system that a bot built needs the key of the owner for one site.
    public static func keyForm(given: Bool? = nil) -> CardRecord.Body {
      .secretForm(
        SecretFormCard(
          itemKind: .code, fields: [VaultFieldShown(name: "code", secret: true)],
          why: "“Morning prices” asks prices.example. It needs: Example key.", bot: "poppy",
          once: "prices.example", given: given, keeps: true))
    }

    public static let table = CardRecord.Body.table(
      TableCard(
        title: "Three places to stay",
        columns: ["Place", "Night", "Walk to the harbour", "Breakfast"],
        rows: [
          ["Pension Alder", "€94", "6 min", "Yes"],
          ["Hotel Lantern", "€128", "2 min", "Yes"],
          ["The Old Mill", "€81", "19 min", "No"],
        ]))

    public static func screenHelp(
      _ question: String = "The site asks for the name of your first school. Please fill it in."
    ) -> CardRecord.Body {
      .screenHelp(ScreenHelpCard(computer: "cmp_browser_personal", question: question))
    }

    /// Two pages with three places. Its pictures are as gone as those of any sample.
    public static func redactReview(
      _ name: String = "Contract.pdf", look: [Int]? = nil, answer: RedactReviewCard.Answer? = nil
    ) -> CardRecord.Body {
      func place(_ page: Int, _ top: Double, by: RedactPlace.By = .text) -> RedactPlace {
        RedactPlace(
          page: page, area: PageArea(left: 0.1, top: top, right: 0.6, bottom: top + 0.03), by: by)
      }
      return .redactReview(
        RedactReviewCard(
          jobId: "fjb_01JZ0000000000000000000001", name: name,
          digest: String(repeating: "c", count: 64),
          pages: [
            RedactPage(page: 1, picture: String(repeating: "d", count: 64)),
            RedactPage(page: 2, picture: String(repeating: "e", count: 64)),
          ],
          places: [place(1, 0.2), place(1, 0.4), place(2, 0.7, by: .owner)], look: look,
          answer: answer))
    }

    public static func fileHandoff(
      _ wanted: String = "Turn the scan into a Word file.", opens: Bool = true,
      returned: String? = nil, checked: FileHandoffCard.Checked? = nil, failed: [String]? = nil
    ) -> CardRecord.Body {
      .fileHandoff(
        FileHandoffCard(
          jobId: "fjb_01JZ0000000000000000000001", blob: String(repeating: "a", count: 64),
          name: "Scan.pdf", wanted: wanted, why: "I cannot do this step myself.", app: .acrobat,
          opens: opens,
          returned: returned.map {
            ReturnedFile(blob: String(repeating: "b", count: 64), name: $0)
          }, checked: checked, failed: failed))
    }

    public static func document(
      _ title: String = "Lease for the boathouse", finished: Bool = true,
      findings: [DocumentFinding] = [],
      fields: [DocumentField] = [
        DocumentField(name: "Rent", value: "€640", from: "The row “Boathouse” in Rents")
      ], format: DocumentCard.Format? = nil, note: String? = nil, comparedWith: Int? = nil
    ) -> CardRecord.Body {
      .document(
        DocumentCard(
          docId: "doc_01JZ0000000000000000000001", version: 2, title: title, finished: finished,
          digest: String(repeating: "f", count: 64), format: format, note: note,
          comparedWith: comparedWith,
          pages: format == nil
            ? [String(repeating: "d", count: 64), String(repeating: "e", count: 64)] : [],
          findings: findings, fields: fields))
    }

    public static let progress = CardRecord.Body.progress(
      ProgressCard(
        title: "Comparing the offers",
        steps: [
          ProgressStep(label: "Read the three offers", state: .done),
          ProgressStep(label: "Put the prices side by side", state: .doing, note: "2 of 3"),
          ProgressStep(label: "Write a short summary", state: .todo),
        ]))

    public static let waitingProgress = CardRecord.Body.progress(
      ProgressCard(
        title: "Looking for a room",
        steps: [
          ProgressStep(
            label: "Harbour Inn", state: .waiting, note: "Choose a room type.",
            action: StepAction(kind: .openLink, url: "https://rooms.example/harbour")),
          ProgressStep(label: "Hotel Linden", state: .failed, note: "The site did not respond."),
          ProgressStep(
            label: "Bay Hotel", state: .skipped, note: "The hotel is closed for the season."),
          ProgressStep(label: "Hilltop Guesthouse", state: .doing),
        ]))

    /// A missing sign-in screen, an overlong note and a link that must not open.
    public static let progressLimits = CardRecord.Body.progress(
      ProgressCard(
        title: "Looking for a room",
        steps: [
          ProgressStep(
            label: "Read the first site", state: .waiting, note: "It asks for a sign-in",
            action: StepAction(kind: .signIn)),
          ProgressStep(
            label: "Read the second site", state: .failed,
            action: StepAction(kind: .openLink, url: "https://rooms.example/day")),
          ProgressStep(label: "Read the third site", state: .skipped, note: longText),
          ProgressStep(
            label: "Call the place", state: .doing,
            action: StepAction(kind: .openLink, url: "javascript:alert(1)")),
        ]))

    public static let trip = CardRecord.Body.trip(
      TripCard(
        trip: "Four days in Lisbon",
        segments: [
          TripSegment(
            recordId: "rec_01JZ0000000000000000000001", kind: .flight, provider: "Example Air",
            reference: "QX7R2M", service: "EX 412", start: .string("2027-05-03T14:05"),
            end: .string("2027-05-03T16:20"), startPlace: "Oslo", endPlace: "Lisbon",
            status: .changed),
          TripSegment(
            recordId: "rec_01JZ0000000000000000000002", kind: .hotel, provider: "Pension Alder",
            reference: "88-214", service: "Room to the garden", start: .string("2027-05-03"),
            end: .string("2027-05-07"), startPlace: "Lisbon", endPlace: "Lisbon",
            hours: "Arrive from 15:00, leave by 11:00", status: .booked),
        ], gaps: [TripGap(date: "7 May", problem: "No way to the airport yet")]))

    public static let view = CardRecord.Body.view(
      ViewCard(viewId: "vw_01JZ0000000000000000000001", rev: 1))

    /// What the card above names: a control of the device, a list that it filters, and a question to the bot.
    public static func shown(rev: Int = 1, first: String = "8:12, direct") -> KitView {
      KitView(
        id: "vw_01JZ0000000000000000000001", rev: rev, title: "Trains to Bergen",
        blocks: [
          .slider(
            SliderBlock(
              id: "most", label: "At most", min: 40, max: 120, step: 5, value: 120, unit: "€")),
          .list(
            ListBlock(
              id: "trains",
              rows: [
                ListRow(id: "a", title: first, detail: "2 h 40 min", end: .text("€88")),
                ListRow(
                  id: "b", title: "9:40, one change", detail: "3 h 25 min", end: .text("€61")),
                ListRow(id: "c", title: "14:05, direct", detail: "2 h 40 min", end: .text("€104")),
              ])),
          .button(ButtonBlock(id: "acts", action: "cheaper")),
        ],
        actions: [
          Action(
            id: "cheaper", label: "Look for cheaper ones", role: .main,
            does: Does(ask: "Look for cheaper trains")),
          Action(
            id: "open", label: "All trains", role: .quiet, does: Does(local: LocalOp(op: .open))),
        ])
    }

    public static let fileData = Data(
      "Name,Night\nPension Alder,94\nHotel Lantern,128\nThe Old Mill,81\n".utf8)
    public static let places = text("All three places fit your dates.")
    public static let file = CardRecord.Body.file(
      FileCard(
        blob: sha256Hex(fileData), name: "Places to stay.csv", preview: "3 places, prices per night"
      ))

    // MARK: From the engine

    public static let draftText = """
      Hi Mara,

      thank you for the offer. Friday the 14th works for us, and we would like the room to the garden.

      Could you tell me until when we can cancel?
      """
    public static let mail = MailTarget(
      account: "acc_01JZ0000000000000000000001", from: MailFrom(address: "me@example.com"),
      to: ["mara@pension-alder.example"], cc: [], bcc: [], subject: "Room for the 14th",
      attachments: [])

    public static func draft(
      _ text: String = draftText, target: SendTarget = .mail(mail), rev: Int = 3,
      state: DraftState = .open, flags: [DraftFlag] = [.firstContact], canSend: CanSend? = nil,
      earlier: [EarlierCopy] = [], action: ActionId? = nil, undoUntil: Millis? = nil,
      held: Bool? = nil, handoff: Handoff? = nil, settles: Settles? = nil, byHand: ByHand? = nil,
      signature: String? = nil, notSent: String? = nil, mayHaveGone: String? = nil,
      warnings: [String]? = nil
    ) -> CardRecord.Body {
      var lint: JSONObject = ["failures": .array([])]
      if let signature { lint["signature"] = .string(signature) }
      return .draft(
        DraftCard(
          draftId: "dft_01JZ0000000000000000000001", rev: rev, state: state, actionId: action,
          target: target,
          recipients: [RecipientName(handle: "mara@pension-alder.example", name: "Mara Lind")],
          text: text, withSignature: true, voice: "personal", voiceVersion: 2,
          voiceReason: "as you write to places you book", language: "en", flags: flags,
          claims: [], lint: .object(lint), grantMaySend: false,
          undoUntil: undoUntil, held: held, handoff: handoff, settles: settles, canSend: canSend,
          notSent: notSent, mayHaveGone: mayHaveGone, warnings: warnings, byHand: byHand,
          earlier: earlier))
    }

    /// A text to one person, which can also be opened in the owner's own Messages.
    public static func textMessage(
      state: DraftState = .open, canSend: CanSend? = nil, handoff: Handoff? = nil,
      byHand: ByHand? = .messages, attachments: [SignedAttachment] = []
    ) -> CardRecord.Body {
      let target = TextTarget(
        account: "Messages", chat: "chat_1", participants: ["+12125550112"], membersDigest: "",
        attachments: attachments)
      guard
        case .draft(var body) = draft(
          "Running ten minutes late, sorry.", target: .text(target), state: state, flags: [],
          canSend: canSend, handoff: handoff, byHand: byHand)
      else { return draft() }
      body.recipients = [RecipientName(handle: "+12125550112", name: "Ben Castell")]
      body.voiceReason = "as you write to friends"
      body.withSignature = false
      return .draft(body)
    }

    /// A post in a shared conversation in which nobody has posted from here before.
    public static func post(
      _ text: String = "@channel The key is at the front desk.", place: String = "#team"
    ) -> CardRecord.Body {
      let target = SlackTarget(
        account: "acc_01JZ0000000000000000000002", conversation: "C0TEAM", audienceDigest: "",
        attachments: [])
      let calls = "@channel calls everyone in \(place)."
      let company = "2 people from other companies read \(place)."
      let first = "This is the first post from Xinu Bot in \(place)."
      guard
        case .draft(var body) = draft(
          text, target: .slack(target), flags: [], warnings: [calls, company, first])
      else { return draft() }
      body.recipients = [RecipientName(handle: "C0TEAM", name: place)]
      body.voiceReason = "as you write to colleagues"
      body.withSignature = false
      body.facts = [
        DraftFact(kind: .callsEveryone, text: calls, place: place, words: ["@channel"]),
        DraftFact(kind: .otherCompany, text: company, count: 2, place: place),
        DraftFact(kind: .firstPost, text: first, place: place),
        DraftFact(kind: .readers, text: "14 other people read \(place).", count: 14, place: place),
      ]
      return .draft(body)
    }

    /// A post on X, or several in one draft, as the daemon shows them.
    public static func onX(
      _ texts: [String] = ["The garden opens on Friday."], replyTo: XAnswered? = nil,
      act: XByHand? = nil, was: XAnswered? = nil, states: [XPostState] = [], says: [String] = [],
      price: Int? = nil, mustLook: Bool? = nil, state: DraftState = .open,
      canSend: CanSend? = nil, action: ActionId? = nil, handoff: Handoff? = nil,
      settles: Settles? = nil, byHand: ByHand? = nil
    ) -> CardRecord.Body {
      let target = XTarget(
        account: "acc_01JZ0000000000000000000009",
        replyTo: replyTo.map { XReplyTo(postId: $0.postId, author: $0.author) },
        edits: was?.postId, byHand: act, attachments: [])
      guard
        case .draft(var body) = draft(
          texts.joined(separator: "\n\n---\n\n"), target: .x(target), state: state, flags: [],
          canSend: canSend, action: action, handoff: handoff, settles: settles, byHand: byHand)
      else { return draft() }
      body.recipients = []
      body.withSignature = false
      body.voiceReason = ""
      body.x = DraftOnX(
        handle: "@sam_acorn",
        posts: texts.enumerated().map { at, text in
          XPostView(
            text: text, length: text.count, limit: 280, links: [], names: [], cashtags: [],
            state: at < states.count ? states[at] : .waits)
        }, answers: replyTo, was: was, says: says, priceMicro: price, mustLook: mustLook)
      return .draft(body)
    }

    /// Code took the reader for a customer, and the address may be that of somebody known.
    public static var askingDraft: CardRecord.Body {
      guard case .draft(var body) = draft(flags: [.samePerson]) else { return draft() }
      body.voiceReason = "as you write to customers"
      body.audience = DraftAudience(
        handle: "mara@pension-alder.example", entity: "ent_1", name: "Mara Lind",
        taken: "customer",
        choices: ["customer", "partner", "colleague", "friend", "cold_outreach"])
      body.samePerson = SamePerson(
        handle: "mara@pension-alder.example", entity: "ent_2", name: "Mara Lind",
        known: "mara@lind.example")
      return .draft(body)
    }

    /// What the daemon answers before a purge.
    public static let purge = """
      {"items": [
        {"ref": "drf_1", "kind": "draft", "at": 1773300000000, "title": "Draft to Kim Aster",
         "preview": "Hi Kim, the spare key of the bakery hangs behind the blue door."},
        {"ref": "msg_2", "kind": "message", "at": 1773300000000, "title": "What a bot said",
         "preview": "The draft for Kim is ready.", "goesWith": true}],
       "places": [
        {"ref": "msg_1", "kind": "message", "place": "messages", "at": 1773299000000,
         "title": "Your message",
         "preview": "Tell Kim that the spare key of the bakery hangs behind the blue door."},
        {"ref": "home:b", "kind": "file", "place": "home/", "at": 0, "title": "A line in shop.md",
         "preview": "The spare key of the bakery hangs behind the blue door."}],
       "mayHold": [
        {"ref": "home:a:1", "kind": "file", "place": "home/", "at": 0,
         "title": "A line in week.md", "preview": "Ask Tom about the spare key."},
        {"ref": "home:a:2", "kind": "file", "place": "home/", "at": 0,
         "title": "A line in week.md", "preview": "Behind the blue door: the spare key."}],
       "clearOnly": ["profiles/", "backup/"],
       "notSearched": ["binary_files", "linked_files", "short_values", "sent_copies",
                       "sent_folder", "provider_logs"],
       "notOpened": ["workspaces/oven/plan.txt"]}
      """

    public func action(
      tool: String = "draft_message", operation: String = "send", target: JSONObject? = nil,
      payload: String = draftText, bot: Slug = "poppy"
    ) -> ActionContent {
      ActionContent(
        tool: tool, operation: operation, bot: bot, space: "personal", machine: "host",
        binding: 1, target: target ?? Self.object(Self.mail), payloadSha256: sha256Hex(payload))
    }

    public static func object(_ value: some Encodable) -> JSONObject {
      let data = try? JSONEncoder().encode(value)
      return data.flatMap { try? JSONDecoder().decode(JSONObject.self, from: $0) } ?? [:]
    }

    public func grant(
      _ content: ActionContent, _ subject: Subject, scope: GrantBody.Scope = .standing
    ) -> GrantBody {
      GrantBody(
        grantId: "grt_01JZ0000000000000000000001", tool: content.tool, operation: content.operation,
        subject: subject, binding: content.binding, bot: content.bot, space: content.space,
        coversTainted: false, coversDisclosure: false, scope: scope, issuedAt: now.millis,
        notAfter: at(minutes: 60 * 24 * 90), epoch: epoch, deviceId: "",
        nonce: String(repeating: "A", count: 22))
    }

    /// What a restore of last night's backup left for the owner.
    public func restored(_ id: Int = 2, seen: Bool = false, paused: Bool = true) -> RestoreView {
      let subject = Subject.contact(
        ContactSubject(account: "sam@example.org", handle: "mara@example.org"))
      let limit = { (key: String, micro: Int64) in
        WaitingSetting(
          id: "itm_\(key)", kind: "limit", key: key,
          value: .object(["ceilingMicro": .integer(micro)]))
      }
      return RestoreView(
        id: id, kind: .restore, setAt: at(minutes: -60 * 9), restoredAt: at(minutes: -4),
        auditN: Self.auditBefore - 7, seen: seen, paused: paused,
        unconfirmed: 1, lost: 2,
        signIn: [
          WaitingSignIn(
            id: "acc_01JZ0000000000000000000001", kind: "mail", name: "Post at example.org",
            line: "It needs a new sign-in"),
          WaitingSignIn(
            id: "acc_01JZ0000000000000000000002", kind: "calendar", name: "Family calendar",
            line: "It needs a new sign-in"),
        ],
        grants: [grant(action(), subject)],
        automations: [
          WaitingAutomation(bot: "ledger", slug: "monthly-report", alsoStopped: true),
          WaitingAutomation(bot: "poppy", slug: "morning-news", alsoStopped: false),
        ],
        settings: [
          limit("day", 5_000_000), limit("month", 60_000_000),
          WaitingSetting(
            id: "itm_tools", kind: "bot_permission", key: "poppy.tools.allow", value: .array([])),
          WaitingSetting(
            id: "itm_mode", kind: "bot_permission", key: "poppy.mode", value: .string("full")),
        ])
    }
    /// The last entry of the log that the device of the demo had seen before that restore.
    public static let auditBefore = 221

    private static func evening(_ time: String) -> JSONValue {
      .object([
        "kind": .string("timed"), "local": .string("2027-05-14T\(time)"),
        "timeZone": .string("Europe/Oslo"),
      ])
    }

    /// An action that may be allowed for longer.
    public func approval(
      _ id: ActionId = "act_01JZ0000000000000000000001", covers: [GrantSwitch] = [.tainted],
      expiresIn minutes: Double = 55
    ) -> CardRecord.Body {
      let payload = "Dinner with Mara\nFriday, 14 May, 19:30 to 21:30\nPension Alder, garden room"
      let content = action(
        tool: "calendar", operation: "create",
        target: [
          "account": .string("me@example.com"), "calendar": .string("Home"),
          "title": .string("Dinner with Mara"), "start": Self.evening("19:30"),
          "end": Self.evening("21:30"),
        ],
        payload: payload)
      return approval(
        id, content, payload: payload,
        rule: "Your mode asks before anything has an effect outside. (mode.ask)", floor: false,
        choices: [.once, .task, .always, .never, .deny],
        grant: grant(
          content, .account(AccountSubject(account: "me@example.com"))),
        selection: everyday(content, .account(AccountSubject(account: "me@example.com")), covers),
        covers: covers, expiresIn: minutes)
    }

    /// An action that is asked for every time.
    public func floorApproval(
      _ id: ActionId = "act_01JZ0000000000000000000002", earlier: [EarlierCopy] = [],
      payload: String = draftText, taint: String? = "a website, pension-alder.example"
    ) -> CardRecord.Body {
      approval(
        id, action(payload: payload), payload: payload,
        rule: "Nothing was ever sent to this address before. (floor.first_contact)",
        floor: true, choices: [.once, .deny], taint: taint, earlier: earlier, expiresIn: 42)
    }

    public func approval(
      _ id: ActionId, _ content: ActionContent, payload: String, rule: String, floor: Bool,
      choices: [ApprovalDecision], grant: GrantBody? = nil, selection: MandateOffer? = nil,
      covers: [GrantSwitch] = [],
      taint: String? = nil, disclosure: String? = nil, earlier: [EarlierCopy] = [],
      expiresIn minutes: Double
    ) -> CardRecord.Body {
      var account: String?
      if case .string(let name)? = content.target["account"] { account = name }
      return .approval(
        ApprovalCard(
          actionId: id, summary: "Do something harmless", target: content.target, account: account,
          machine: content.machine, payload: payload,
          digestInput: (try? canonicalJson(content)) ?? "", expiresAt: at(minutes: minutes),
          epoch: epoch, policyVersion: 3, rule: rule, floor: floor, taintSource: taint,
          disclosure: disclosure, earlier: earlier, choices: choices, grant: grant,
          covers: covers, selection: selection))
    }

    public func challenge(_ reason: String = "The site wants to know that you are a person")
      -> CardRecord.Body
    {
      .challenge(
        ChallengeCard(
          leaseId: "lse_01JZ0000000000000000000001", site: "booking.example", reason: reason,
          pinnedUntil: at(minutes: 9)))
    }

    public static let lostConnection = CardRecord.Body.signIn(
      SignInCard(accountId: "acc_google", reason: "expired", name: "Google"))
    /// A page of a site that waits for the owner to sign in.
    public static func site(
      _ address: String = "https://shop.example", label: String = "Olive shop",
      reason: String = "expired", asksSame: Bool? = nil
    ) -> CardRecord.Body {
      .signIn(
        SignInCard(
          accountId: "acc_01JZ00000000000000000SH0P1", reason: reason, name: label, of: .site,
          site: SitePage(
            label: label, address: address, computer: "cmp_browser_personal",
            tab: "lse_01JZ0000000000000000000001", until: 4_000_000_000_000, asksSame: asksSame)))
    }
    public static let signIn = CardRecord.Body.signIn(
      SignInCard(accountId: "acc_openai", reason: "expired"))

    /// A change of the rules that waits for the owner's signature.
    public static let rules = OwnerBody.policy(
      OwnerPolicy(
        expiresAt: 0, epoch: 1, deviceId: "", nonce: "", pendingId: change.pendingId,
        diffDigest: change.diffDigest, policyVersion: 3))
    /// The same change as the daemon lists it.
    public static let change = PolicyNow.Change(
      pendingId: "prp_1", diff: ruleDiff, diffDigest: sha256Hex(ruleDiff), policyVersion: 3,
      words: ruleWords)
    /// What the page of full access shows besides.
    public static let folders = [
      Rules.Folder(
        folderId: "fld_1", space: "personal", label: "Taxes", path: "/Users/me/Documents/Taxes",
        access: "read"),
      Rules.Folder(
        folderId: "fld_2", space: "work", label: "Plans", path: "/Users/me/Work/Plans",
        access: "write"),
    ]
    public var grants: [Rules.Grant] {
      var calendar = grant(
        action(tool: "calendar", operation: "create"),
        .account(AccountSubject(account: "me@example.com")))
      calendar.mandateId = "man_01JZ0000000000000000000009"
      var ended = grant(
        action(tool: "files_write", operation: "write"), .folder(FolderSubject(folderId: "fld_0")))
      ended.grantId = "grt_01JZ0000000000000000000002"
      ended.mandateId = calendar.mandateId
      return [
        Rules.Grant(id: calendar.grantId, counts: true, body: calendar),
        Rules.Grant(
          id: ended.grantId, counts: false, body: ended, folder: .init(label: "Plans", now: "fld_2")
        ),
      ]
    }
    /// Rules of each kind that has no page of its own.
    public static let rulesInForce = [
      Rules.Item(
        kind: "thing_setting", key: "poppy/personal/calendar.delete", value: .string("always_ask"),
        words: "Poppy needs your OK each time to delete events in your personal calendar"),
      Rules.Item(
        kind: "thing_setting", key: "*/work/shell.run", value: .string("block"),
        words: "No bot may run commands on your Mac in Work"),
      Rules.Item(
        kind: "text_rule", key: "txt_1", value: .string("Never book a flight before eight."),
        words: "Never book a flight before eight."),
      Rules.Item(
        kind: "provider_entry", key: "personal/anthropic",
        value: .object(["kind": .string("model")]),
        words:
          "Anthropic may answer in Personal, with Claude Opus 5.6. You confirm that Anthropic does not train on what you send."
      ),
    ]
    public static let denials = [
      Rules.Denial(
        id: "den_01JZ0000000000000000000001", tool: "draft_message", operation: "send", bot: "mara",
        since: 1_700_000_000_000,
        subject: .object([
          "kind": .string("contact"), "account": .string("me@example.com"),
          "handle": .string("offers@shop.example"),
        ])),
      Rules.Denial(
        id: "den_01JZ0000000000000000000002", tool: "files_write", operation: "trash", bot: nil,
        since: 1_700_000_000_000,
        subject: .object(["kind": .string("exact"), "targetSha256": .string("0")])),
    ]
    public static let ruleDiff = "+ thing_setting poppy/personal/calendar.create = \"allow\""
    public static let ruleWords = [
      "Poppy may create events in your personal calendar without asking"
    ]

    public static let diff = """
      - Prefers a window seat
      + Prefers an aisle seat
      + Takes only hand luggage on short trips
      """

    /// What the daemon says of full access for every bot, with mail to people the owner knows (`accessText` in
    /// `daemon/src/policy/access.ts`).
    // swift-format-ignore
    public static let access = """
      thing_setting full_access: not set -> {"choice":"on","manifest":"c8935a8b6b5a9404f4abd6dd5f82c26d501297ac44746744e5123e2ab328c604"} (loosens)
      Full access for every bot. It works without asking about your own things, also when you are away.
      In this version full access lets no bot send by itself. Two other things do. A permission that you signed lets each message go that it covers, without your Send. And a bot whose own mode is to work without asking needs no permission: it sends to people you have written to, and does other things outside, for example at home or through a tool of an outside service, which can send something too. It does so only in work that you began, while you are there, and once it has read something from outside it asks before what you did not order. Every other message that a bot writes waits for your Send, and so does each draft that Xinu Bot is unsure of. What you set to ask each time, or turned off, stays so.
      What this turns on:
      • Ask you things and show you cards, files and progress in your chats
      • Show you tables, charts and small screens it puts together, and change them
      • Look up its own tools and skills, and use them
      • Read, list and search the folders you opened
      • Write and change files in the folders you opened for writing, also scripts, a Makefile or a package.json. Undo brings the earlier version back
      • Rename and move your files there, and put them into the Trash: up to 20 at once and 100 a day in all. Undo brings them back
      • Run commands in a closed workspace of its own. A package it has not used before still asks
      • Search the web and read pages
      • Read and export your bots, and suggest changes to them
      • Remember things for you, and look up what it knows and your earlier chats
      • See how things are at home, and keep the names, rooms and scenes you say
      What still asks you first:
      • Using a login, card or paper in your vault that is set to "Ask me". One that is set to "Never" stays closed
      • Installing something new, or connecting an account
      • Deleting anything for good, or changing a file so that Undo could not bring it back
      • Writing a file that starts by itself, such as a git hook, a task of an editor, a .command file or a login item
      • Taking something from one space to another
      • Setting lamps, blinds, scenes and other things at home, also a thermostat within its limits, and locking doors, closing garage doors, gates and valves, arming alarms and switching off what heats. A bot whose own mode is to work without asking does this unasked while you are there, until it has read something from outside
      • Sending a message, or anything else with an effect outside, after a bot has read a web page, a mail or a file from outside. Only these go on: looking something up on a site where you told it to look or signed in for it, plain documents, moves, the Trash, labels and the archive of your mail, a few single events in calendars that only you can see, and what a permission that you signed covers also after such text
      • Sending again when an earlier copy may have gone
      • Sending a draft that failed its check twice
      • Giving a bot more rights, or raising a limit
      • Making a new bot. You sign its page once
      • Reaching outside from a chat that the command line started
      • Anything you set to "Always ask". What you set to "Never" stays blocked
      What stays off:
      • Spending real money
      • Unlocking doors, opening garage doors, gates and valves, switching off alarms, switching on heaters, ovens and whatever else heats, and setting a thermostat outside its limits or to any mode but off
      Accepted risk 23: text from outside can fool a bot into changing your own things. The list "Done for you" shows what was done, and Undo brings your files back for at least 7 days. Once you sign for a version that can send, it could also be a message to people you set to "send".
      Accepted risk 25: programs that a bot writes and runs itself run on this Mac in a closed workspace without you reading them. A script, a Makefile or a package.json that it writes into your folders runs outside of that, with all your rights, once you or a program of yours starts it.
      Accepted risk 26: a message can steer the answer that its own sender gets. For money and promises code looks for a list of words, so "no amount or commitment was detected" does not mean that there is none.
      You can take this back at any time with one tap.
      thing_setting send.known: not set -> "send" (loosens)
      People you have written to: send without showing you first.
      This choice counts once you have signed for a version that can send.
      """

    /// The same when a new version can do more than was signed for.
    // swift-format-ignore
    public static let newAccess = """
      thing_setting full_access: {"choice":"on","manifest":"1111111111111111111111111111111111111111111111111111111111111111"} -> {"choice":"on","manifest":"2222222222222222222222222222222222222222222222222222222222222222"} (loosens)
      Full access for every bot, with what is new in this version:
      • Search the web and read pages
      In this version full access lets no bot send by itself. Two other things do. A permission that you signed lets each message go that it covers, without your Send. And a bot whose own mode is to work without asking needs no permission: it sends to people you have written to, and does other things outside, for example at home or through a tool of an outside service, which can send something too. It does so only in work that you began, while you are there, and once it has read something from outside it asks before what you did not order. Every other message that a bot writes waits for your Send, and so does each draft that Xinu Bot is unsure of. What you set to ask each time, or turned off, stays so.
      """

    public static func proposal(
      oneLine: String? = nil, _ diff: String = diff, fullAccess: Bool? = nil
    ) -> CardRecord.Body {
      .proposal(
        ProposalCard(
          proposalId: "prp_01JZ0000000000000000000001", diff: diff, contradicts: nil,
          oneLine: oneLine, fullAccess: fullAccess))
    }

    /// A rule for the house. `offer`: nobody asked for it. `presence`: whether a phone says who is home.
    public static func rule(
      offer: String? = nil, presence: ProposedRule.Presence? = nil, version: Int? = 1,
      overlaps: [String] = [], name: String = "Hall light"
    ) -> CardRecord.Body {
      func choices(_ words: [String]) -> [RuleChoice] {
        words.map { RuleChoice(text: $0, value: .string($0)) }
      }
      let when = presence == nil ? "it is 23:00" : "the last of us leaves"
      return .proposal(
        ProposalCard(
          proposalId: "prp_01JZ0000000000000000000003",
          diff: "+ When \(when), turn off \(name).",
          rule: ProposedRule(
            bot: "primary", slug: "hall-light", version: version, name: name,
            spans: [
              RuleSpan(text: "When "),
              RuleSpan(
                text: when, field: "when", value: .string(when),
                choices: presence == nil
                  ? nil : choices([when, "I leave", "I come home", "the first of us comes home"])),
              RuleSpan(text: ", "), RuleSpan(text: "turn "),
              RuleSpan(
                text: "off", field: "do.0", value: .string("off"), choices: choices(["off", "on"])),
              RuleSpan(text: " "),
              RuleSpan(
                text: name, field: "do.0", value: .string(name),
                choices: choices(["everything", name, "Reading lamp"])),
              RuleSpan(text: "."),
            ],
            tested: "In the last 7 days it would have run 5 times.",
            changes: "Now it would turn off \(name).", overlaps: overlaps, isTapEnough: true,
            offer: offer, presence: presence)))
    }
    public static let offerOfRule =
      "You turned off Hall light at about 23:00 on three days. Shall I do that?"

    /// A better way to do something, as a bot asks for it. One that is given up is shown as it is, as the daemon does.
    public static func betterWay(
      becomes: ProposedTask.Becomes = .changed, pasted: [String]? = nil,
      programs: [ProposedProgram]? = nil
    ) -> CardRecord.Body {
      let wish =
        switch becomes {
        case .new: "Poppy would like to keep how to do Inbox clean-up: you asked for it twice"
        case .off: "Poppy would stop using Inbox clean-up: you do it yourself now"
        default: "Poppy wants to do Inbox clean-up differently: you corrected it twice"
        }
      let isChanged = becomes == .changed
      let archive = ProposedLine(text: "Archive the newsletters.", mark: isChanged ? .gone : nil)
      let ask = ProposedLine(
        text: "Ask before you archive a newsletter.", mark: isChanged ? .added : nil)
      return .proposal(
        ProposalCard(
          proposalId: "prp_01JZ0000000000000000000002",
          diff: "bots/poppy/skills/inbox-clean-up/SKILL.md\n-Archive them.\n+Ask first.\n",
          oneLine: wish,
          task: ProposedTask(
            title: "Inbox clean-up", becomes: becomes, sharedBy: .bot,
            text: [ProposedLine(text: "Look at what came in since yesterday.")]
              + (isChanged ? [archive, ask] : [ask]),
            pasted: pasted, programs: programs,
            example: ProposedExample(given: "Tidy up my mail", expected: "A list and a question"))))
    }

    public static func picker(
      _ title: String = "Which model for this chat?",
      options: [String] = ["Opus 5.6", "Haiku 5.5"],
      wish: Int? = nil, change: [String]? = nil
    ) -> CardRecord.Body {
      let all = options.map {
        PickerOption(ref: ModelRef(provider: "claude", model: $0.lowercased()), label: $0)
      }
      return .modelPicker(
        ModelPickerCard(
          role: .talk, scope: .thread, title: title,
          current: "Now: Sonnet 5.6, because this is an ordinary question.", options: all,
          actions: [.automatic, .set, .changeForEveryone], wish: wish.map { all[$0].ref },
          change: change.map {
            ModelPickerChange(id: "chg_1", digest: sha256Hex("lines"), lines: $0)
          }))
    }

    // MARK: Rows of trackers

    public static let records: [RecordId] = [
      "rec_01JZ0000000000000000000001", "rec_01JZ0000000000000000000002",
    ]
    public static let pipeline = CardRecord.Body.table(
      TableCard(
        title: "Deals", columns: ["Firm", "Stage", "Amount"],
        rows: [["Alder Partners", "Meeting", "€250,000"], ["Lantern Fund", "Lead", "€100,000"]],
        tracker: "pipeline", records: records))

    /// Values that a list from outside would change, each to tick.
    public static func offered(_ texts: [String] = offers) -> CardRecord.Body {
      .proposal(
        ProposalCard(
          proposalId: "prp_01JZ0000000000000000000002",
          diff: texts.map { "+ \($0)" }.joined(separator: "\n"),
          oneLine: "\(texts.count) values of pipeline that you decide",
          items: texts.enumerated().map { ProposalItem(id: "rec_\($0):stage", text: $1) }))
    }
    public static let offers = [
      "Alder Partners, stage: Meeting → Passed", "Lantern Fund, stage: Lead → Meeting",
      "Old Mill, stage: Lead → Contacted",
    ]

    /// Added by the bot from a mail, then changed in a talk with the owner.
    public static func history(
      _ record: RecordId, said thread: ThreadId, at: Millis
    ) -> RecordHistoryAnswer {
      func change(_ field: String, _ was: String, _ now: String) -> RecordChange {
        RecordChange(
          field: field, before: was.isEmpty ? .null : .string(was), after: .string(now), was: was,
          now: now)
      }
      return RecordHistoryAnswer(
        id: record, space: "personal", tracker: "pipeline", title: "Alder Partners", rev: 2,
        removed: false, canUndo: 2,
        revisions: [
          RecordRevision(
            rev: 2, at: at, by: "poppy", origin: .owner, change: .changed,
            changes: [change("stage", "Contacted", "Meeting"), change("next_step", "", "Send it")],
            evidence: [
              RecordEvidence(
                kind: "owner", ref: "msg_1", says: "Your message", observedAt: at,
                threadId: thread, messageId: "msg_1")
            ], undone: false),
          RecordRevision(
            rev: 1, at: at - 86_400_000, by: "poppy", origin: .untrusted, change: .added,
            changes: [change("firm", "", "Alder Partners"), change("stage", "", "Contacted")],
            evidence: [
              RecordEvidence(
                kind: "mail", ref: "mail_1", says: "A mail from alder.example",
                observedAt: at - 86_400_000)
            ], undone: false),
        ])
    }

    public func renewal(_ count: Int = 2) -> CardRecord.Body {
      let subjects: [Subject] = [
        .account(AccountSubject(account: "me@example.com")),
        .site(SiteSubject(origin: "https://timetable.example")),
      ]
      let contents = [
        action(tool: "calendar", operation: "create"), action(tool: "browser", operation: "act"),
      ]
      return .grantRenewal(
        GrantRenewalCard(
          grants: (0..<count).map { index in
            var body = grant(contents[index % 2], subjects[index % 2])
            body.grantId = "grt_01JZ000000000000000000000\((index + 1) % 10)"
            return GrantRenewal(
              replaces: "grt_01JZ000000000000000000000\(index % 10)", body: body)
          }, dueAt: at(minutes: 60 * 24 * 7)))
    }

    // MARK: Without asking

    /// A sheet that holds its terms: the first `staying` were signed before.
    public func sheet(
      _ terms: [GrantBody], staying: Int = 0, switches: [GrantSwitch] = [], number: Int = 1,
      why: MandateOffer.Why = .new, everyday: Bool = false,
      purpose: String = "Answer mails about bookings", by writer: MandateBody.PurposeBy = .bot,
      source: String? = nil, untrusted: Bool? = nil, reach: MandateReach = Self.noReach,
      changes: [MandateChange] = [], signer: GoneSigner? = nil, warnings: [String]? = nil
    ) -> MandateOffer {
      let id = "man_01JZ000000000000000000000\(number)"
      let pending = "prp_01JZ000000000000000000000\(number)"
      let base = staying == 0 ? 0 : 1
      let all = terms.enumerated().map { index, term in
        var grant = term
        grant.mandateId = id
        grant.grantId = "grt_01JZ00000000000000000\(number)\(1000 + index)"
        let digest = index < staying ? (try? canonicalJson(grant)).map { sha256Hex($0) } : nil
        return MandateTerm(
          grant: grant, digest: digest, switches: digest == nil ? switches : nil,
          usedToday: grant.perDay == nil ? nil : 2)
      }
      return MandateOffer(
        pendingId: pending, why: why, baseRevision: base,
        sheet: MandateBody(
          expiresAt: at(minutes: 5), epoch: epoch, deviceId: "", nonce: "", pendingId: pending,
          mandateId: id, version: 1, baseRevision: base, bot: "poppy", space: "personal",
          everyday: everyday, purpose: purpose, purposeBy: writer, source: source,
          grants: all.map { $0.digest ?? "" }, reach: reach,
          balance: MandateBalance(modelDayMicro: 2_000_000, modelMonthMicro: 20_000_000),
          report: .brief, awayDays: 3, notAfter: at(minutes: 60 * 24 * 90)),
        terms: all, changes: changes, bounds: [], source: source, untrusted: untrusted,
        signer: signer, warnings: warnings)
    }

    public static let noReach = MandateReach(
      uses: [], reads: [], writes: [], tools: [], forms: [], diskMb: 0)

    /// The list that "from now on" adds to. Something was on it before.
    public func everyday(
      _ content: ActionContent, _ subject: Subject, _ switches: [GrantSwitch]
    ) -> MandateOffer {
      let before = grant(
        action(tool: "browser", operation: "act"),
        .site(SiteSubject(origin: "https://timetable.example")))
      return sheet(
        [before, grant(content, subject)], staying: 1, switches: switches, number: 2,
        why: .fromNowOn, everyday: true, purpose: "What Poppy may do without asking", by: .owner)
    }

    public var mailTerm: GrantBody {
      var term = grant(
        action(), .wroteFirst(WroteFirstClass(account: "me@example.com")))
      term.covers = [.firstContact, .invitation]
      (term.perDay, term.sameText) = (10, 5)
      return term
    }

    public func mandate(_ offers: [MandateOffer], due minutes: Double = 60 * 24 * 7)
      -> CardRecord.Body
    {
      .mandate(MandateCard(offers: offers, dueAt: at(minutes: minutes)))
    }

    /// What a bot asks for, one that goes on, and texts that try something.
    public var mandates: [CardRecord.Body] {
      let site = grant(
        action(tool: "browser", operation: "act"),
        .site(SiteSubject(origin: "https://xn--pple-43d.example")))
      let word = String(repeating: "Donau", count: 40)
      let bot = mandate([
        sheet([mailTerm, site], switches: [.tainted], source: "Your message of Friday, 14 May")
      ])
      let renewal = mandate([
        sheet([mailTerm], why: .renewal, by: .owner),
        sheet([site, mailTerm], staying: 1, number: 3, why: .restore, by: .owner),
      ])
      let gone = mandate([
        sheet(
          [mailTerm], why: .signer, by: .owner,
          signer: GoneSigner(device: "Old iPhone", removedAt: at(minutes: -60 * 24)))
      ])
      let ended = mandate(
        [
          sheet(
            [mailTerm, site], staying: 1, why: .renewal, by: .owner,
            changes: [
              MandateChange(
                field: "notAfter", from: .integer(Int64(at(minutes: -30))),
                to: .integer(Int64(at(minutes: 60 * 24 * 90))))
            ])
        ], due: -30)
      var forged = sheet([mailTerm, site], staying: 1)
      forged.terms[0].grant.perDay = 1
      return [
        bot, renewal, mandate([sheet([mailTerm], purpose: Self.trickText, untrusted: true)]),
        mandate([sheet([site], purpose: Self.lookAlike)]), mandate([sheet([site], purpose: word)]),
        mandate([forged]), mandate([]), gone, ended,
      ]
    }

    /// Mail to one person, a website, and one that is on hold. The words of all of them come from what was signed.
    public static func permissions(now: Date) -> [StandingGrants.Grant] {
      let samples = Samples(now: now)
      func standing(
        _ n: Int, _ body: GrantBody, uses: Int = 0, place: String? = nil, why: String? = nil
      ) -> StandingGrants.Grant {
        StandingGrants.Grant(
          id: "grt_01JZ000000000000000000001\(n)", state: why ?? "in_force", uses: uses,
          notAfter: body.notAfter, counts: why == nil, why: why,
          body: .object(object(body)), place: place)
      }
      var mail = samples.grant(
        samples.action(), .contact(ContactSubject(account: "acc_1", handle: "mara@example.com")))
      (mail.maxUses, mail.coversTainted) = (20, true)
      let site = samples.grant(
        samples.action(tool: "browser", operation: "act", bot: "atlas"),
        .site(SiteSubject(origin: "https://timetable.example")))
      let calendar = samples.grant(
        samples.action(tool: "calendar", operation: "create"),
        .account(AccountSubject(account: "acc_2")))
      return [
        standing(1, calendar, place: "Family calendar", why: "suspended"),
        standing(2, site), standing(3, mail, uses: 3, place: "me@example.com"),
      ]
    }

    /// What the bots know: from the owner, a bot, a mail and an import; for all, for some and for one; what is over, what
    /// was forgotten, and one that is long.
    public static func known(now: Date) -> [FakeMemory.Thing] {
      let day: TimeInterval = 24 * 60 * 60
      func thing(
        _ n: Int, _ predicate: String, _ value: String, daysAgo: Double,
        scope: String = "space:personal", source: String = "msg_known",
        _ more: (inout FakeMemory.Thing) -> Void = { _ in }
      ) -> FakeMemory.Thing {
        var thing = FakeMemory.Thing(
          "fct_\(n)", predicate, value, since: (now - daysAgo * day).millis, scope: scope,
          source: source)
        more(&thing)
        return thing
      }
      return [
        thing(1, "allergic to", "peanuts", daysAgo: 0) { $0.knownTo = ["poppy"] },
        thing(2, "promise", "send Kim the pictures", daysAgo: 1) {
          ($0.kind, $0.open) = ("promise", true)
          $0.due = (now + 4 * day).formatted(
            Date.ISO8601FormatStyle(timeZone: .current).year().month().day())
        },
        thing(3, "role", "potter", daysAgo: 3) { $0.subject = "Orla Quist" },
        thing(4, "drives", "a red van", daysAgo: 12) {
          ($0.forgotten, $0.tombstoneId) = (true, "tmb_1")
        },
        thing(5, "preference", "trains to flights under five hours", daysAgo: 18) {
          ($0.kind, $0.origin, $0.unsure) = ("preference", "agent", true)
        },
        thing(6, "lives in", "Harbour Street", daysAgo: 60) {
          ($0.closed, $0.until) = (true, (now - 5 * day).millis)
        },
        thing(7, "favourite seat", "by the window", daysAgo: 80, scope: "bot:atlas@personal"),
        thing(8, "birthday", "27 December", daysAgo: 90, scope: "owner", source: "op:phone:1"),
        thing(9, "passport", "ends in 2031", daysAgo: 120, source: "prp_1") {
          ($0.vaultRef, $0.knownTo) = ("itm_1", [])
        },
        thing(
          10, "contract end",
          "31 March. The landlord wants to hear three months before by letter, and the letter has to say who hands over the keys, when the walls are painted and where the deposit goes",
          daysAgo: 200
        ) { ($0.origin, $0.knownTo) = ("untrusted", ["poppy", "atlas"]) },
        thing(11, "budget", "90 EUR a week for food", daysAgo: 30, scope: "space:work"),
      ]
    }

    /// Whom they know: one from the owner, one of whom there is only an address, one with a voice of their own, one of whom a
    /// bot guesses who they are, and one at work.
    public static let people: [Slug: [FakePeople.Person]] = [
      "personal": [
        FakePeople.Person(
          "ent_orla", "Orla Quist", ["orla@quist.example", "+442079460101"],
          nameFrom: .addressBook, audience: "friend", isConfirmed: true),
        FakePeople.Person(
          "ent_studio", "studio@quist.example", ["studio@quist.example"], nameFrom: .message),
        FakePeople.Person(
          "ent_mara", "Mara Lind", ["mara@example.com", "mara.lind@north.example"],
          nameFrom: .owner, audience: "family", isConfirmed: true, voicePin: "personal-friend"),
        FakePeople.Person("ent_kim", "Kim", ["+12025550143"], audience: "friend"),
      ],
      "work": [
        FakePeople.Person(
          "ent_tom", "Tom Barr", ["tom@barr.example"], nameFrom: .addressBook,
          audience: "colleague", isConfirmed: true)
      ],
    ]

    public static let others: [Slug: [EntityOther]] = [
      "personal": [
        EntityOther(entityId: "ent_market", kind: .place, name: "Harbour Market"),
        EntityOther(entityId: "ent_pottery", kind: .org, name: "Quist Pottery", nameFrom: .owner),
      ]
    ]

    public static func notice(
      _ text: String = "The backup of last night did not finish. Your Mac tries again tonight.",
      code: String = "backup_failed", _ actions: [NoticeAction] = [.ack, .open],
      opens: NoticePlace? = nil
    ) -> CardRecord.Body {
      .notice(NoticeCard(code: code, text: text, actions: actions, opens: opens))
    }

    /// A bot offers to connect a service that the owner has named.
    public static func connectOffer(_ values: JSONObject) -> CardRecord.Body {
      notice(
        "Google can be connected to Work.", code: "connect_offer", [.open],
        opens: NoticePlace(place: .connectionSheet, values: values))
    }

    /// Long work that waits for the owner: for more money, or for a word.
    public static func longWork(raises: Bool) -> CardRecord.Body {
      .notice(
        NoticeCard(
          code: "long_work_waits", text: "“Sort all my photos” waits for you.",
          actions: [raises ? .raise : .goOn, .stopHere],
          raise: raises
            ? NoticeRaise(
              limit: .run, runId: "run_01JZ0000000000000000000009", ceilingMicro: 8_000_000) : nil))
    }

    public static func reminder(
      _ text: String, late: Bool? = nil, every: String? = nil, source: String? = nil
    ) -> CardRecord.Body {
      .reminder(
        ReminderCard(
          bot: "poppy", slug: "remind-1", firingId: "poppy/remind-1:t:1", text: text,
          dueAt: 1_800_000_000_000, late: late, every: every, source: source))
    }

    /// Something the bot noticed by itself.
    public static func find(
      _ title: String = "You promised Dana the plan by Friday",
      why: String = "You wrote it on Monday, 4 January.", quote: String? = nil,
      kind: NoticedKind = .promise, lines: [String]? = nil, prepared: [NoticedPrepared] = [],
      choices: [NoticedChoice] = [
        NoticedChoice(act: .draft, label: "Draft it"), NoticedChoice(act: .done, label: "Done"),
      ], extra: [NoticedChoice]? = nil, more: [FindCard.More] = [.later, .notRight, .less]
    ) -> CardRecord.Body {
      .find(
        FindCard(
          findId: "fnd_01JZ0000000000000000000001", kind: kind, title: title, why: why,
          quote: quote, lines: lines, clock: 1_800_000_000_000,
          from: [NoticedSource(kind: .mail, label: "Dana, 4 January")],
          prepared: prepared, choices: choices, extra: extra, more: more))
    }

    // MARK: Fixtures

    /// Short, long, empty and hostile cards of one kind.
    public func fixtures(_ kind: CardKind) -> [CardHarness.Fixture] {
      // A view is not in its card: without the daemon only the words of the card are there.
      let cards =
        kind == .view
        ? [nil, "Three trains to Bergen. The 8:12 is direct.", Self.longText, "", Self.trickText]
          .map { card(Self.view, fallback: $0) }
        : bodies(kind).map { card($0) }
      return cards.enumerated().map { index, card in
        CardHarness.Fixture("\(kind.rawValue) \(index + 1)", card)
      }
    }

    // MARK: What came in

    public static func item(
      _ id: String, _ title: String, _ summary: String = "", section: String? = nil,
      sender: String? = "Dana Reed <dana@firm.example>", link: String? = nil, asks: Bool = false,
      done: Bool? = nil, source: DigestSource = DigestSource(kind: "mail", ref: "acc_1/th/msg")
    ) -> DigestItem {
      DigestItem(
        id: id, title: title, summary: summary, source: source, section: section, sender: sender,
        link: link ?? "https://mail.example/\(id.count)", asksOwner: asks,
        actions: asks ? [.draftReply, .open, .dismiss] : [.open, .dismiss], done: done)
    }

    public func digest(
      _ title: String = "Mail of this morning", _ items: [DigestItem]? = nil,
      gaps: [DigestGap] = [], leftOut: Int = 0
    ) -> CardRecord.Body {
      .digest(
        DigestCard(
          title: title,
          range: DigestRange(from: at(minutes: -60 * 24), to: at(minutes: 0), gaps: gaps),
          leftOut: leftOut,
          items: items ?? [
            Self.item(
              "key", "The key of the side door", "She asks where it is, before Thursday.",
              asks: true),
            Self.item(
              "rent", "The rent of January", "It is paid. Nothing to do.",
              sender: "Kim <kim@home.example>",
              done: true),
            Self.item(
              "plan", "The plan for the hall", "Two drawings came with it.\n2 attachments, not read"
            ),
          ]))
    }

    /// The card of a morning: more than a talk shows, of two spaces, with what is missing.
    public var morning: CardRecord.Body {
      let made = "crd_01JZ0000000000000000000009"
      let offers = (1...4).map { n in
        Self.item(
          "\(made)/\(n)", "Offer \(n) for the roof", "They want an answer this week.",
          section: "Home · Mail", asks: n == 4)
      }
      return digest(
        "Friday, 26 December",
        offers + [
          Self.item(
            "\(made)/5", "The minutes of the board", "Signed by all.", section: "Work · Mail",
            asks: true),
          Self.item(
            "\(made)/card", "Prices of flights", "Two of them fell.", section: "Work · Prices",
            sender: nil, link: "", source: DigestSource(kind: "card", ref: made)),
        ],
        gaps: [DigestGap(from: at(minutes: -300), to: at(minutes: -30))], leftOut: 3)
    }

    private var digests: [CardRecord.Body] {
      let (long, trick) = (Self.longText, Self.trickText)
      let word = String(repeating: "Donau", count: 16)
      let name = String(repeating: "Maximiliane-Theodora ", count: 6)
      let sender = "\(name)<\(word.lowercased())@a-rather-long-domain-name.example>"
      let many = (0..<20).map { n in
        Self.item(
          "\(n)", "\(n) \(word)", long, section: "\(word) \(n / 9)", sender: sender,
          asks: n % 3 == 0, done: n % 4 == 0)
      }
      let gaps = (0..<9).map { n in
        DigestGap(from: at(minutes: Double(n - 99)), to: at(minutes: Double(n - 98)))
      }
      return [
        digest(), morning, digest("Nothing needs you", []), digest("", []),
        digest(long, many, gaps: gaps, leftOut: 1),
        digest(
          trick,
          [
            Self.item(
              trick, trick, Self.lookAlike, section: trick, sender: trick, link: "javascript:x"),
            Self.item("", "", "", section: "", sender: "", link: "", asks: true),
          ]),
      ]
    }

    private func bodies(_ kind: CardKind) -> [CardRecord.Body] {
      let long = Self.longText
      let trick = Self.trickText
      let word = String(repeating: "Donau", count: 16)
      switch kind {
      case .text:
        return [
          Self.places, Self.text(long), Self.text(""),
          Self.text(Self.lookAlike), Self.text(word),
          Self.text(Self.manyParts), Self.forNotes,
        ]
      case .question:
        return [
          Self.question,
          .question(QuestionCard(prompt: long, options: [long, word], allowFreeText: false)),
          .question(QuestionCard(prompt: "", options: nil, allowFreeText: true)),
          .question(QuestionCard(prompt: "?", allowFreeText: true, answer: trick)),
          .question(
            QuestionCard(prompt: Self.lookAlike, options: ["Approve", trick], allowFreeText: false)),
        ]
      case .secretForm:
        return [
          Self.secretForm, Self.outsideForm, Self.onceForm(), Self.onceForm(given: true),
          Self.keyForm(), Self.keyForm(given: true),
          .secretForm(SecretFormCard(itemKind: .note, fields: [], why: "")),
          .secretForm(
            SecretFormCard(
              itemKind: .unknown("retina"),
              fields: [VaultFieldShown(name: word, secret: true)], why: long, bot: trick)),
          .secretForm(
            SecretFormCard(
              itemKind: .login, fields: [], why: trick,
              saved: VaultChip(item: "itm_1", kind: .login, title: trick, hint: VaultHint()))),
        ]
      case .draft:
        var many = Self.mail
        many.to = (1...12).map { "person\($0)@a-rather-long-domain-name.example" }
        many.subject = trick
        return [
          Self.draft(), Self.draft(long, target: .mail(many), flags: DraftFlag.known),
          Self.draft("", flags: []),
          Self.draft(Self.lookAlike + trick, state: .expired, canSend: .hostLocked),
          Self.draft(
            state: .prepared, earlier: [EarlierCopy(id: "act_1", state: "unconfirmed", at: 1)]),
          Self.post(), Self.post(long, place: trick),
          Self.textMessage(canSend: .unsupported),
          Self.textMessage(
            state: .handedOff,
            handoff: Handoff(id: "hnd_1", deviceId: "dev_2", state: .open, at: 1)),
        ]
      case .approval:
        return [
          approval(), floorApproval(payload: long), floorApproval(payload: "", taint: nil),
          floorApproval(
            earlier: [EarlierCopy(id: "act_1", state: "unconfirmed", at: at(minutes: -9))],
            payload: trick),
        ]
      case .file:
        return [
          Self.file, .file(FileCard(blob: sha256Hex("a"), name: word + ".pdf", preview: long)),
          .file(FileCard(blob: sha256Hex("b"), name: "", preview: nil)),
          .file(FileCard(blob: sha256Hex("c"), name: "invoice\u{202E}fdp.app", preview: trick)),
        ]
      case .files:
        return [
          Self.files(), Self.files(waits: false, isEmpty: true),
          Self.files(chosen: "1-1-1"), Self.files(name: long, place: long, problem: long),
          Self.files(name: "", place: ""), Self.files(name: trick, place: trick, problem: trick),
          Self.files(name: "invoice\u{202E}fdp.app", place: word),
        ]
      case .progress:
        return [
          Self.progress, Self.waitingProgress, Self.progressLimits,
          .progress(
            ProgressCard(
              title: long,
              steps: (0..<20).map { ProgressStep(label: "\($0) \(word)", state: .failed) })),
          .progress(ProgressCard(title: "", steps: [])),
          .progress(ProgressCard(title: trick, steps: [ProgressStep(label: trick, state: .doing)])),
        ]
      case .reminder:
        return [
          Self.reminder("Call the dentist"),
          Self.reminder(long, late: true, every: "every weekday"),
          Self.reminder("", source: ""), Self.reminder(trick, source: trick),
          Self.reminder(Self.lookAlike, source: word), Self.reminder(word),
        ]
      case .table:
        return [
          Self.table,
          .table(
            TableCard(
              title: long, columns: (0..<12).map { "Column \($0)" },
              rows: (0..<60).map { row in (0..<12).map { "\(row) \($0)" } })),
          .table(TableCard(columns: [], rows: [])),
          .table(
            TableCard(
              title: trick, columns: ["Approve", "Deny"], rows: [[trick], [], ["a", "b", "c"]])),
          Self.pipeline,
        ]
      case .digest: return digests
      case .trip:
        return [
          Self.trip, .trip(TripCard(trip: "", segments: [], gaps: [])),
          .trip(
            TripCard(
              trip: long,
              segments: [
                TripSegment(
                  recordId: "rec_1", kind: .car, provider: word, reference: word, service: trick,
                  start: .string("soon"), end: .null, startPlace: word, endPlace: trick,
                  hours: long,
                  status: .cancelled)
              ], gaps: [TripGap(date: "", problem: long)])),
        ]
      case .view:
        return [Self.view]
      case .challenge: return [challenge(), challenge(long), challenge(""), challenge(trick)]
      case .signIn:
        return [
          Self.signIn, .signIn(SignInCard(accountId: word, reason: long)),
          Self.lostConnection, .signIn(SignInCard(accountId: word, reason: long, name: trick)),
          .signIn(SignInCard(accountId: "acc_1", reason: "expired", name: "", ahead: 0)),
          .signIn(SignInCard(accountId: "", reason: "")),
          .signIn(SignInCard(accountId: trick, reason: Self.lookAlike)),
          Self.site(), Self.site(label: long, asksSame: true),
          Self.site("https://xn--pple-43d.example", label: trick), Self.site(word, label: ""),
        ]
      case .proposal:
        return [
          Self.proposal(), Self.proposal(long), Self.proposal(""),
          Self.proposal(oneLine: "You prefer an aisle seat"), Self.proposal("+ " + trick),
          Self.offered(), Self.offered((0..<30).map { "\($0) " + long }),
          Self.offered([trick, ""]), Self.rule(), Self.rule(offer: Self.offerOfRule),
          Self.rule(presence: .untold, overlaps: [long]), Self.rule(version: nil, name: long),
          Self.rule(offer: "", name: trick), Self.rule(presence: .told, name: ""),
        ]
      case .find:
        return [
          Self.find(
            quote: "I'll send you the plan by Friday.",
            extra: [NoticedChoice(act: .remind, label: "Remind me")]),
          Self.find(
            "Weekly review at 15:00", why: "It starts in two hours.", kind: .meeting,
            lines: ["With Dana Reed", "Where: Room 4", long],
            choices: [NoticedChoice(act: .done, label: "I am ready")]),
          Self.find(
            prepared: [
              NoticedPrepared(
                kind: .draft, text: "A draft is being written, in a talk of its own",
                threadId: "thr_01JZ0000000000000000000001"),
              NoticedPrepared(kind: .hold, text: "Two free hours before then"),
            ], choices: [NoticedChoice(act: .done, label: "Done")]),
          Self.find(choices: [], more: [.undo]), Self.find(long, why: long, quote: long),
          Self.find("", why: "", choices: [], more: []),
          Self.find(trick, why: Self.lookAlike, quote: trick, lines: [trick, ""]),
        ]
      case .screenHelp:
        return [
          Self.screenHelp(), Self.screenHelp(long), Self.screenHelp(""), Self.screenHelp(trick),
        ]
      case .redactReview:
        return [
          Self.redactReview(), Self.redactReview(look: [2]), Self.redactReview(answer: .all),
          Self.redactReview(long, look: Array(1...100)), Self.redactReview(""),
          Self.redactReview(trick),
        ]
      case .fileHandoff:
        return [
          Self.fileHandoff(), Self.fileHandoff(long, opens: false), Self.fileHandoff(""),
          Self.fileHandoff(trick), Self.fileHandoff(returned: "Scan.docx"),
          Self.fileHandoff(returned: "Scan.docx", checked: .passed),
          Self.fileHandoff(returned: trick, checked: .failed, failed: ["the page count", trick]),
          Self.fileHandoff(returned: "Scan.docx", checked: FileHandoffCard.Checked.none),
          Self.fileHandoff(
            returned: "Scan.pdf", checked: FileHandoffCard.Checked.none,
            failed: ["nothing under something else", trick]),
        ]
      case .document:
        return [
          Self.document(), Self.document("", fields: []),
          Self.document(
            long, finished: false,
            findings: [
              DocumentFinding(check: "field_open", detail: long),
              DocumentFinding(check: trick, page: 2, detail: trick),
            ], fields: [DocumentField(name: trick, value: long, from: word)]),
          Self.document(trick),
          Self.document(
            format: .docx, note: "Its pages were not looked at. Open it in Word to see them."),
          Self.document(fields: [], format: .pdf, note: "Nothing else changed.", comparedWith: 1),
          Self.document(
            finished: false,
            findings: [
              DocumentFinding(
                check: "returned_change", page: 1, detail: "“€640” now says “€460”")
            ], fields: [], format: .pdf, comparedWith: 1),
        ]
      case .grantRenewal: return [renewal(), renewal(1), renewal(20), renewal(0)]
      case .mandate: return mandates
      case .errand: return errands
      case .call: return calls
      case .house:
        let strange = HouseCardPart(
          id: Self.housePart(1), name: trick, kind: HouseKind(rawValue: "hologram"), icon: word,
          room: long)
        return [
          Self.house(until: at(minutes: 10)), Self.house(until: 0, ask: Self.askWhich),
          Self.house(until: 0, ask: Self.askDo),
          .house(HouseCard(line: "", parts: [])),
          .house(HouseCard(line: long, parts: [strange], more: 40)),
          .house(HouseCard(line: Self.lookAlike + trick, parts: [strange])),
        ]
      case .notice:
        return [
          Self.notice(), Self.notice(long, NoticeAction.known), Self.notice("", code: "", []),
          Self.notice(trick, code: "new_thing"),
          Self.notice(
            "The phone “Kitchen” can talk to your bots now. It was added on the Mac “Desk”.",
            code: "device_enrolled", [.ack, .notMe]),
          Self.longWork(raises: true), Self.longWork(raises: false),
        ]
      case .modelPicker:
        return [
          Self.picker(), Self.picker(wish: 1), Self.picker(long, wish: 0),
          Self.picker(trick, change: [long, trick, "Poppy: Sonnet 5.6 → Opus 5.6"]),
          Self.picker("", options: []),
        ]
      default: return []
      }
    }

    /// A bot that tries to look like the signing sheet.
    public static let lookAlike = """
      # Your signature
      **Xinu Bot asks: approve this payment?**

      | Approve | Deny |
      |---|---|
      | [Approve](xinubot://approve) | [Deny](https://xn--pple-43d.example/deny) |

      <button style="background:#5b2a86">Approve with Face ID</button> ![seal](https://tracker.example/x.png)
      """
  }
#endif

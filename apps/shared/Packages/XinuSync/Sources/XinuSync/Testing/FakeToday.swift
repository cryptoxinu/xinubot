#if DEBUG
  import Foundation
  import XinuProtocol

  /// The day of the fake daemon. A row leaves it when the owner has answered, as in `daemon/src/attention/today.ts`.
  extension FakeDaemon {
    /// Every device hears that something of the day is another one.
    public func change(today: Today) {
      self.today = today
      append(.inboxChanged(inbox), in: nil)
    }

    /// What a part of the day means from now on. The other parts stay as they are.
    func hour(_ request: DayPartRequest, _ device: DeviceId) throws -> DayPartAnswer {
      guard let time = request.time else { throw refusal(.unsupported) }
      var times: JSONObject = [:]
      if case .object(let value)? = state["dayparts"]?.value,
        case .object(let before)? = value["times"]
      {
        times = before
      }
      times[request.part.rawValue] = .string(time)
      store("dayparts", .object(["times": .object(times)]), device)
      return DayPartAnswer(part: request.part.rawValue, time: time)
    }

    /// Whether the bots look by themselves.
    func noticing(_ request: NoticingRequest, _ device: DeviceId) -> NoticingAnswer {
      store("noticing", .object(["on": .bool(request.on)]), device)
      return NoticingAnswer(on: request.on)
    }

    /// What the owner says to a reminder, on whichever device. "Undo" brings back what the last word took away.
    func remind(
      _ words: [String], _ request: ReminderStateRequest, _ device: DeviceId
    ) throws -> ReminderAnswer {
      guard words.count == 4 else { throw refusal(.notFound) }
      let (bot, slug) = (words[1], words[2])
      let answer = try heard(request, ReminderAnswer(bot: bot, slug: slug, line: "Done."))
      reminded.append(request)
      if request.state == .undo {
        today = todayBefore ?? today
      } else if request.change == nil, request.state != .edit || request.at != nil {
        todayBefore = today
        leave { $0.on?.bot == bot && $0.on?.slug == slug }
        for card in cards where card.state == .open {
          guard case .reminder(let body) = card.body, body.bot == bot, body.slug == slug else {
            continue
          }
          resolve(card.id, by: device)
        }
      }
      append(
        .automationChanged(
          AutomationChanged(bot: bot, slug: slug, version: 1, enabled: true, holds: [])), in: nil)
      return answer
    }

    /// What the owner says to a thing that a bot noticed. After a yes it stands with what is ready, and all else ends it.
    func notice(
      _ id: NoticedId, _ request: FindStateRequest, _ device: DeviceId
    ) throws -> FindStateAnswer {
      let isUndo = request.state == .undo
      let days = [today, todayBefore].compactMap(\.self)
      guard
        let row = days.flatMap(\.parts).flatMap(\.rows).first(where: { $0.on?.findId == id })
      else { throw refusal(.notFound) }
      noticed.append(request)
      if isUndo {
        today = todayBefore ?? today
      } else {
        todayBefore = today
        leave { $0.on?.findId == id }
        if request.state == .yes, request.act != .done, var day = today {
          var ready = row
          (ready.actions, ready.says, ready.why) = ([.done], ["Done"], "It is ready.")
          day.parts.insert(TodayPart(name: .prepared, rows: [ready]), at: 0)
          today = day
        }
      }
      let state: Noticed.State = request.state == .yes ? .yes : isUndo ? .told : .dismissed
      append(.findChanged(FindChanged(findId: id, space: "personal", state: .told)), in: nil)
      return FindStateAnswer(
        find: Noticed(
          id: id, kind: NoticedKind(rawValue: row.kind), space: "personal", state: state,
          title: row.title, why: row.why ?? "", from: [], prepared: [],
          choices: [], more: [], at: 0))
    }

    /// It knows two times in words: a clear one, and an hour that could be meant in two ways.
    private func heard(
      _ request: ReminderStateRequest, _ usual: ReminderAnswer
    ) throws -> ReminderAnswer {
      var answer = usual
      switch request.words {
      case nil where request.change?.when != nil: answer.line = "It comes tomorrow at 21:00."
      case nil: break
      case "tomorrow at 9:00": answer.line = "It comes tomorrow at 9:00."
      case "tomorrow at nine":
        answer.line = "It comes tomorrow at 9:00."
        answer.other = ReminderOther(
          label: "21:00 instead",
          change: ReminderChange(when: ReminderWhen(at: "2027-03-15T21:00")))
      default: throw refusal(.unsupported, ["reason": .string("not_read")])
      }
      return answer
    }

    /// One thing of a list is put away, and the rest of the list stays. The card ends with the last one that can be
    /// answered. False when the answer is another one.
    func putAway(_ card: CardRecord, _ answer: JSONValue?, by device: DeviceId) -> Bool {
      guard case .digest(var list) = card.body, case .object(let fields)? = answer,
        case .string(let item)? = fields["item"], fields["action"] == .string("dismiss")
      else { return false }
      for place in list.items.indices where list.items[place].id == item {
        list.items[place].done = true
      }
      leave { $0.on?.cardId == card.id && $0.on?.itemId == item }
      update(card.id) { [list] in $0.body = .digest(list) }
      let isOver = list.items.allSatisfy { thing in
        thing.done == true || !(thing.asksOwner || thing.actions.contains { $0 != .open })
      }
      if isOver { resolve(card.id, by: device) }
      return true
    }

    /// A message that a bot sends by itself and that still waits is a draft again, and leaves the list.
    func takeBack(_ card: CardRecord, _ answer: JSONValue?) -> Bool {
      guard case .draft(var draft) = card.body, case .object(let fields)? = answer,
        fields["action"] == .string("undo"), case .string(let action)? = fields["actionId"],
        activity.contains(where: { $0.actionId == action && $0.state == .waiting })
      else { return false }
      activity.removeAll { $0.actionId == action }
      (draft.state, draft.actionId, draft.undoUntil) = (.open, nil, nil)
      draft.rev += 1
      update(card.id) { [draft] in $0.body = .draft(draft) }
      return true
    }

    private func leave(_ isGone: (TodayRow) -> Bool) {
      guard var day = today else { return }
      for place in day.parts.indices { day.parts[place].rows.removeAll(where: isGone) }
      day.parts.removeAll(where: \.rows.isEmpty)
      day.quiet = day.parts.allSatisfy { [.done, .heldBack].contains($0.name) }
      today = day
    }
  }
#endif

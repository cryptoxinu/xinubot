#if DEBUG
  import XinuProtocol

  /// The kept views of the fake daemon. It names them after their title, and has no limits.
  public struct FakeKeptViews: Sendable {
    public private(set) var views: [ViewId: KeptView] = [:]

    private var sorted: [KeptView] {
      views.values.sorted { ($0.changedAt, $0.id) > ($1.changedAt, $1.id) }
    }
    var all: [KeptView] { sorted.filter { $0.removedAt == nil } }
    var removed: [KeptView] { sorted.filter { $0.removedAt != nil } }

    /// Each revision, the newest first.
    func revisions(of view: KitView) -> ViewRevisionsAnswer {
      ViewRevisionsAnswer(
        rev: view.rev,
        revisions: (1...max(view.rev, 1)).reversed().map {
          ViewRevision(
            rev: $0, at: Millis($0) * 60_000, by: .bot, line: $0 == 1 ? "" : "Changed \($0).")
        })
    }

    /// Nil where the view is not in the state for it.
    mutating func change(
      _ view: KitView, of thread: ThreadRecord, card: CardId, _ step: String, _ fields: JSONObject,
      at now: Millis
    ) -> KeptView? {
      let was = views[view.id]
      guard var kept = was ?? (step == "keep" ? new(view, thread, card, now) : nil) else {
        return nil
      }
      switch step {
      case "keep":
        if case .string(let name)? = fields["name"] { kept.name = name }
      case "places":
        if case .bool(let on)? = fields["pin"] { kept.places.pin = on }
        if case .bool(let on)? = fields["home"] { kept.places.home = on }
        if case .bool(let on)? = fields["widget"] { kept.places.widget = on }
      case "restore": kept.removedAt = nil
      // DELETE names the view alone.
      case view.id: kept.removedAt = now
      default: return nil
      }
      views[view.id] = kept
      return kept
    }

    mutating func reword(_ id: ViewId, to name: String) { views[id]?.name = name }

    private func new(
      _ view: KitView, _ thread: ThreadRecord, _ card: CardId, _ now: Millis
    ) -> KeptView {
      KeptView(
        id: view.id, bot: thread.bot, space: thread.space, threadId: thread.id, cardId: card,
        name: view.title, title: view.title, rev: view.rev, keptAt: now, changedAt: now,
        places: ViewPlaces(pin: false, home: false, widget: false))
    }
  }
#endif

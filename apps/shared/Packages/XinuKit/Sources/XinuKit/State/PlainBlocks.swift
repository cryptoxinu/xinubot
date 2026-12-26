import XinuProtocol

/// A part that this app cannot draw says what it holds as a list: one of a newer version, and one with too little in it
/// for a drawing. One that has no words is left out, and a screen says that something cannot be shown yet only where it
/// would be empty without it.
extension KitView {
  var inPlainWords: KitView {
    var gone: Set<BlockId> = []
    var view = self
    view.blocks = blocks.compactMap { block in
      let plain = block.inPlainWords
      if plain == nil { gone.insert(block.id) }
      return plain
    }
    guard !gone.isEmpty else { return view }
    // A heading over nothing goes as well.
    while true {
      let empty = view.blocks.filter { block in
        if case .tabs = block { return false }
        return !block.inside.isEmpty && block.inside.allSatisfy(gone.contains)
      }
      if empty.isEmpty { return view.blocks.isEmpty ? notYet : view }
      gone.formUnion(empty.map(\.id))
      view.blocks.removeAll { gone.contains($0.id) }
    }
  }
}

extension KitView {
  /// Nothing of the view is left: one line says so, in the words of the host where it has said it already.
  private var notYet: KitView {
    var view = self
    let said = blocks.lazy.compactMap { block -> LeftOutBlock? in
      if case .leftOut(let block) = block { block } else { nil }
    }.first
    view.blocks = [
      .leftOut(
        said
          ?? LeftOutBlock(
            id: blocks.first?.id ?? "", was: "", why: .notYet, text: KitWords.notYet))
    ]
    return view
  }
}

extension Block {
  /// The block itself where it is drawn, and nothing where it has no words.
  var inPlainWords: Block? {
    switch self {
    // The host had such a part and sends only that it is not there.
    case .leftOut(let block) where block.why == .notYet && Self.drawnSince.contains(block.was):
      return nil
    default:
      guard !isDrawn, let list = asList else { return self }
      // Under its title alone it would say that nothing is there yet.
      return list.rows.isEmpty && (list.title == nil || holdsSomething) ? nil : .list(list)
    }
  }

  /// Kinds that a host from before says it cannot show.
  private static let drawnSince: Set<String> = ["map", "board", "tree", "drawing", "timer"]

  private var isDrawn: Bool {
    switch self {
    case .map(let map): map.stops.count { $0.spot != nil } > 1
    case .board(let board): !board.lanes.isEmpty
    case .tree(let tree): !tree.nodes.isEmpty
    case .drawing(let drawing):
      drawing.shapes.contains { DrawingShape.Kind.known.contains($0.kind) }
    case .unknown: false
    default: true
    }
  }

  /// The words of a drawing, row by row: for the largest letters, for "Copy", and for a tile.
  var asList: ListBlock? {
    switch self {
    case .map(let map): map.plain
    case .board(let board): board.plain
    case .tree(let tree): tree.plain
    case .drawing(let drawing): drawing.plain
    case .timer(let timer): timer.plain
    case .unknown(_, let raw): Self.plain(raw)
    default: nil
    }
  }

  /// Whether there is anything in a part that has no words for it.
  private var holdsSomething: Bool {
    switch self {
    case .map(let map): !map.stops.isEmpty
    case .board(let board): board.lanes.contains { !$0.tokens.isEmpty }
    case .tree(let tree): !tree.nodes.isEmpty
    case .drawing(let drawing): !drawing.shapes.isEmpty
    default: true
    }
  }

  /// What a kind of a newer version says: its title, and the things in it that have one.
  private static func plain(_ raw: JSONValue) -> ListBlock {
    guard case .object(let fields) = raw else { return ListBlock(id: "", rows: []) }
    func title(_ fields: JSONObject) -> String? {
      ["title", "label", "name"].lazy.compactMap { fields[$0]?.text }.first
    }
    let lists = fields.keys.sorted().map { key -> [ListRow] in
      guard case .array(let items) = fields[key] else { return [] }
      return items.compactMap { item in
        guard case .object(let item) = item, let title = title(item) else { return nil }
        return ListRow(title: title, detail: item["detail"]?.text)
      }
    }
    return ListBlock(
      id: fields["id"]?.text ?? "", title: title(fields),
      rows: lists.max { $0.count < $1.count } ?? [])
  }
}

extension MapBlock {
  var plain: ListBlock {
    let lead: ListBlock.Lead? =
      stops.contains { $0.state != nil }
      ? .state : stops.contains { $0.at != nil } ? .time : route == true ? .number : nil
    return ListBlock(
      id: id, when: when, title: title, aside: aside, lead: lead,
      rows: stops.map {
        ListRow(id: $0.id, title: $0.title, detail: $0.place, state: $0.state, at: $0.at)
      })
  }
}

extension BoardBlock {
  var plain: ListBlock {
    let tokens = lanes.flatMap(\.tokens)
    let lead: ListBlock.Lead? =
      tokens.contains { $0.emoji != nil }
      ? .emoji : tokens.contains { $0.letters != nil } ? .letters : nil
    return ListBlock(
      id: id, when: when, title: title, aside: aside, lead: lead,
      rows: lanes.flatMap { lane in
        lane.tokens.map {
          ListRow(
            id: $0.id, title: $0.title, emoji: $0.emoji, letters: $0.letters, group: lane.title,
            pick: $0.pick,
            cells: $0.cells)
        }
      }, more: more, means: means)
  }
}

extension TreeBlock {
  /// The two of a pair with their score, round by round; in any other tree each one and where it leads.
  var plain: ListBlock {
    let names = Dictionary(nodes.map { ($0.id, $0.title) }) { first, _ in first }
    let rows = nodes.compactMap { node -> ListRow? in
      let sides = node.sides ?? []
      let pair = sides.map(\.title).nonEmpty?.joined(separator: " – ")
      guard let title = node.title ?? pair else { return nil }
      let scores = sides.compactMap { $0.score.flatMap { Value($0) } }
      let score =
        scores.count == sides.count && scores.count == 2
        ? scores.compactMap(\.plainWords).joined(separator: " – ") : nil
      let won = score == nil ? sides.first { $0.won == true }.map { KitWords.won($0.title) } : nil
      let next = sides.isEmpty ? node.to.flatMap { names[$0] ?? nil }.map { "→ \($0)" } : nil
      return ListRow(
        id: node.id, title: title,
        detail: [node.detail, won, next].compactMap(\.self).nonEmpty?.joined(separator: " · "),
        end: score.map { .text($0) }, group: node.round, pick: node.pick)
    }
    return ListBlock(
      id: id, when: when, title: title, aside: aside, lead: kind == .chain ? .number : nil,
      rows: rows, means: means)
  }
}

extension DrawingBlock {
  /// Who sits where, or what else has a name in it.
  var plain: ListBlock {
    let seats = shapes.filter { $0.kind == .seat && $0.title != nil }
    let named = seats.isEmpty ? shapes : seats
    return ListBlock(
      id: id, when: when, title: title, aside: aside,
      rows: named.compactMap { shape in
        shape.title.map {
          ListRow(id: shape.id, title: $0, pick: shape.pick)
        }
      }, means: means)
  }
}

extension TimerBlock {
  private static let minute = 60

  /// How long it is, or when it ends. Nothing runs down.
  var plain: ListBlock {
    let isWhole = (seconds ?? 0) % Self.minute == 0
    let length = seconds.map { Value.number(Double(isWhole ? $0 / Self.minute : $0)) }
    return ListBlock(
      id: id, when: when, lead: until == nil ? nil : .time,
      rows: [ListRow(title: label, end: until == nil ? length : nil, at: until)],
      unit: isWhole ? "min" : "s")
  }
}

extension Value {
  init?(_ scalar: Scalar) {
    switch scalar {
    case .number(let number): self = .number(number)
    case .text(let text): self = .text(text)
    case .flag, .unknown: return nil
    }
  }

  var plainWords: String? {
    switch self {
    case .number(let number): Written.written(Rules.sayNumber(number), in: .current)
    case .text(let text): text
    default: nil
    }
  }
}

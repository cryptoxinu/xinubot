import Foundation
import GRDB
import XinuProtocol

extension Store {
  /// Applies events in order, each once, in one transaction with the cursor. An event at or below the cursor is
  /// skipped; a hole throws and changes nothing.
  @discardableResult
  public func apply(_ events: [EventFrame]) async throws -> Int {
    try await db.write { db in
      var last = try XinuStore.link(db).lastSeq
      for event in events where event.seq > last {
        guard event.seq == last + 1 else {
          throw StoreError.hole(expected: last + 1, got: event.seq)
        }
        try apply(event, db)
        last = event.seq
      }
      try db.execute(sql: "UPDATE link SET last_seq = ?", arguments: [last])
      return last
    }
  }

  /// Older events of one thread. They fill gaps in the mirror and never overwrite something newer. What the log did
  /// not bring yet is left to it: each event comes in once. `isWhole`: nothing in the thread is older.
  public func backfill(
    _ events: [EventFrame], of thread: ThreadId, isWhole: Bool = false
  ) async throws {
    try await db.write { db in
      // Newest first, so that a card comes in with the state it ended in.
      let last = try XinuStore.link(db).lastSeq
      for event in events.sorted(by: { $0.seq > $1.seq }) where event.seq <= last {
        try backfill(event, db)
      }
      guard let first = events.map(\.seq).min() ?? (isWhole ? last + 1 : nil) else { return }
      try db.execute(
        sql: """
          INSERT INTO history (thread_id, first_seq, is_whole) VALUES (?, ?, ?)
          ON CONFLICT (thread_id) DO UPDATE SET first_seq = min(first_seq, excluded.first_seq),
            is_whole = is_whole OR excluded.is_whole
          """, arguments: [thread, first, isWhole])
    }
  }

  /// Replaces the mirror. Everything that was removed since the last ledger line is handled first, in the same
  /// transaction, so a crash in between leaves the old cursors (R-133).
  public func replace(with snapshot: Snapshot) async throws {
    try await db.write { db in
      let before = try XinuStore.link(db)
      if (before.epoch != 0 && before.epoch != snapshot.epoch)
        || snapshot.missed.contains(where: { $0.kind == .purge })
      {
        try db.execute(sql: "UPDATE link SET purge_generation = purge_generation + 1")
      }
      for entry in snapshot.missed {
        try remove(refs: entry.refs, seqs: entry.seqs ?? [], db)
        try drop(reworded: entry.reworded ?? [], db)
        let kept = ClientEntry(
          kind: .init(rawValue: entry.kind.rawValue)!, id: entry.id, refs: entry.refs,
          proof: entry.proof)
        try keepEntry(kept, n: entry.n, db)
      }
      try dropMirror(db)
      if before.epoch == 0 {
        // Made before this device had heard an epoch, so not before a restore.
        try db.execute(
          sql: "UPDATE outbox SET epoch = ? WHERE epoch = 0", arguments: [snapshot.epoch])
      } else if before.epoch != snapshot.epoch {
        try endEpoch(db)
      }
      for thread in snapshot.threads { try put(thread, db) }
      try db.execute(sql: "DELETE FROM views WHERE thread_id NOT IN (SELECT id FROM threads)")
      // Neither a surviving thread nor its card proves that the owner still keeps the view.
      // A jump can miss both the keep and the removal. Wait for the list or a direct reading.
      if before.lastSeq != snapshot.seq {
        try db.execute(sql: "UPDATE views SET pending = 1; DELETE FROM kept_views")
      } else {
        let threads = Set(snapshot.threads.map(\.id))
        try Self.changeKept(db) { $0.removeAll { !threads.contains($0.threadId) } }
      }
      for message in snapshot.messages { try put(message, seq: nil, db) }
      for card in snapshot.cards { try put(card, seq: nil, db) }
      for (index, bot) in snapshot.bots.enumerated() { try put(bot, index, db) }
      for run in snapshot.runs {
        try put(run.run, in: run.threadId, since: run.startedAt, seq: snapshot.seq, db)
      }
      for entry in snapshot.state { try put(entry, db) }
      // The snapshot has every open card. An answer to another one can do nothing any more.
      try db.execute(
        sql: """
          UPDATE outbox SET state = 'expired' WHERE state = 'held' AND card_id IS NOT NULL
            AND card_id NOT IN (SELECT id FROM cards WHERE state = 'open');
          DELETE FROM half_written WHERE card_id NOT IN (SELECT id FROM cards WHERE state = 'open');
          DELETE FROM ordered_tries WHERE card_id NOT IN (SELECT id FROM cards WHERE state = 'open');
          """)
      try db.execute(
        sql: """
          UPDATE link SET last_seq = ?, state_seq = ?, ledger_n = ?, epoch = ?, next_expected_at = ?, inbox = sealed(?),
            paused = ifnull(?, paused), needs_snapshot = 0, view_generation = view_generation + 1,
            snapshot_generation = snapshot_generation + 1
          """,
        arguments: [
          snapshot.seq, snapshot.stateSeq, snapshot.ledgerN, snapshot.epoch,
          snapshot.nextExpectedAt.value, try encoded(snapshot.inbox), snapshot.paused,
        ])
    }
  }

  /// After so long without the daemon nobody knows what of this is still so. All that it can send again goes, and the
  /// next snapshot brings it anew. What the owner wrote stays, and so does what was removed. Returns whether it went.
  @discardableResult
  public func dropOldMirror(at now: Millis) async throws -> Bool {
    let isOld = try await db.write { db in
      let link = try XinuStore.link(db)
      guard let last = link.lastContact, now - last > Self.offlineLimit else { return false }
      try dropMirror(db)
      try db.execute(
        sql: """
          DELETE FROM views;
          DELETE FROM kept_views;
          DELETE FROM house;
          DELETE FROM permissions;
          DELETE FROM lists;
          UPDATE link SET last_seq = 0, state_seq = 0, needs_snapshot = 1, inbox = NULL;
          """)
      return true
    }
    if isOld { try files.dropSeen() }
    return isOld
  }

  /// "Device offline limit" in the contracts.
  static let offlineLimit: Millis = 30 * 24 * 60 * 60 * 1000

  public func setBots(_ bots: [BotRecord]) async throws {
    try await db.write { db in
      try db.execute(sql: "DELETE FROM bots")
      for (index, bot) in bots.enumerated() { try put(bot, index, db) }
    }
  }

  /// Forgets everything: a revocation or an unpair.
  public func erase() async throws {
    try await db.write { db in
      try dropMirror(db)
      let tables = [
        "outbox", "ledger", "composer", "half_written", "uploads", "originals", "views",
        "kept_views", "house", "permissions", "lists", "quick",
      ]
      for table in tables {
        try db.execute(sql: "DELETE FROM \(table)")
      }
      try db.execute(
        sql: """
          UPDATE link SET purge_generation = purge_generation + 1,
            last_seq = 0, state_seq = 0, ledger_n = 0, epoch = 0, next_expected_at = NULL,
            last_contact = NULL, paused = 0, needs_snapshot = 1, needs_ledger = 0, inbox = NULL
          """)
      try dropVault(db)
    }
    files.dropAll()
  }

  // MARK: One event

  private func apply(_ event: EventFrame, _ db: Database) throws {
    try db.execute(
      sql: "INSERT INTO events (seq, thread_id, type, json) VALUES (?, ?, ?, sealed(?))",
      arguments: [event.seq, event.threadId, event.type, try encoded(event)])
    switch event.payload {
    case .threadCreated(let change):
      try put(change.thread, db)
      // From here on this device hears all of it.
      try db.execute(
        sql: "INSERT OR REPLACE INTO history (thread_id, first_seq, is_whole) VALUES (?, ?, 1)",
        arguments: [change.thread.id, event.seq])
    case .threadUpdated(let change): try put(change.thread, db)
    case .messageCreated(let change): try put(change.message, seq: event.seq, db)
    case .messageBlock(let change): try put(change, event, db)
    case .vaultSaved(let saved):
      if let message = saved.messageId { try show(saved.chip, in: message, db) }
      try vaultChanged(db)
    case .vaultChanged(let change):
      try rename(change.chip.item, to: change.chip, db)
      try vaultChanged(db)
    case .vaultRemoved(let gone):
      try rename(gone.item, to: nil, db)
      try dropFromVault(gone.item, db)
      try vaultChanged(db)
    case .vaultOpeners: try vaultChanged(db)
    case .runState(let change):
      if let thread = event.threadId {
        try put(change, in: thread, since: event.at, seq: event.seq, db)
      }
    case .stepProgress(let step):
      try db.execute(
        sql: "UPDATE runs SET progress = sealed(?) WHERE id = ?",
        arguments: [step.summary, step.runId])
    case .cardCreated(let change), .cardUpdated(let change):
      try put(change.card, seq: event.seq, db)
      // An acknowledgement changes the vault list without changing the item.
      if case .notice(let notice) = change.card.body,
        ["vault_were_always", "vault_new_value", "vault_device_gone"].contains(notice.code)
      {
        try vaultChanged(db)
      }
    case .cardSeen(let change): try put(change.card, seq: event.seq, db)
    case .approvalRequested(let change): try put(change.card, seq: event.seq, db)
    case .draftChanged(let change):
      try db.execute(
        sql: "INSERT OR REPLACE INTO drafts (id, card_id, json) VALUES (?, ?, sealed(?))",
        arguments: [change.draftId, change.cardId, try encoded(change)])
    case .actionState(let change):
      try db.execute(
        sql: "INSERT OR REPLACE INTO actions (id, state) VALUES (?, ?)",
        arguments: [change.actionId, change.state.rawValue])
      try db.execute(
        sql: "DELETE FROM outbox WHERE state = 'accepted' AND instr(opened(route), ?)",
        arguments: [change.actionId])
    case .inboxChanged(let change):
      try db.execute(sql: "UPDATE link SET inbox = sealed(?)", arguments: [try encoded(change)])
    case .systemPaused: try db.execute(sql: "UPDATE link SET paused = 1")
    case .systemResumed: try db.execute(sql: "UPDATE link SET paused = 0")
    case .purgeApplied(let purge):
      try remove(refs: purge.refs, seqs: purge.seqs, db)
      try drop(reworded: purge.reworded ?? [], db)
      if let proof = purge.proof {
        try keepEntry(
          ClientEntry(kind: .purge, id: purge.tombstoneId, refs: purge.refs, proof: proof),
          n: purge.n, db)
      }
      try db.execute(
        sql: "UPDATE link SET ledger_n = max(ledger_n, ?), purge_generation = purge_generation + 1",
        arguments: [purge.n])
    case .deviceChanged(let change):
      // Kept as the daemon signed it, so that this device can bring it back after a restore.
      if let entry = change.entry { try keepEntry(entry, n: 0, db) }
    case .viewChanged(let change):
      try heard(of: change.viewId, rev: change.rev, db)
      try Self.changeKept(db) { views in
        guard let place = views.firstIndex(where: { $0.id == change.viewId }) else { return }
        views[place].rev = change.rev
        // Newer rows are no change of the view, so the list keeps its order (R-620).
        if change.data != true { views[place].changedAt = event.at }
      }
    case .viewKept(let change):
      try Self.changeKept(db) { views in
        views.removeAll { $0.id == change.viewId }
        if let view = change.view { views.append(view) }
      }
      // What the owner removed is on this device no more. Brought back, it is read again.
      if change.view == nil {
        try db.execute(sql: "DELETE FROM views WHERE id = ?", arguments: [change.viewId])
        try db.execute(sql: "UPDATE link SET view_generation = view_generation + 1")
      }
    default: break
    }
  }

  private func backfill(_ event: EventFrame, _ db: Database) throws {
    switch event.payload {
    case .messageCreated(let change):
      let known = try Bool.fetchOne(
        db, sql: "SELECT 1 FROM messages WHERE id = ?", arguments: [change.message.id])
      if known == nil {
        try put(change.message, seq: event.seq, db)
        try readOn(change.message, after: event, db)
      } else {
        try db.execute(
          sql: "UPDATE messages SET seq = coalesce(seq, ?) WHERE id = ?",
          arguments: [event.seq, change.message.id])
      }
    case .cardCreated(let change), .cardUpdated(let change):
      try db.execute(
        sql: "UPDATE cards SET seq = max(coalesce(seq, 0), ?) WHERE id = ?",
        arguments: [event.seq, change.card.id])
      if db.changesCount == 0 { try put(change.card, seq: event.seq, db) }
    default:
      // What a module draws from, such as the line below a message.
      try db.execute(
        sql:
          "INSERT OR IGNORE INTO events (seq, thread_id, type, json) VALUES (?, ?, ?, sealed(?))",
        arguments: [event.seq, event.threadId, event.type, try encoded(event)])
    }
  }

  /// The log keeps the words that a message began with. What became of them, such as something that went to the vault or
  /// came back, is told by later events, and those came in before this one.
  private func readOn(_ message: MessageRecord, after event: EventFrame, _ db: Database) throws {
    let later = try String.fetchAll(
      db,
      sql: """
        SELECT opened(json) FROM events WHERE thread_id = ? AND seq > ?
          AND type IN ('message.block', 'vault.saved') AND instr(opened(json), ?) ORDER BY seq
        """, arguments: [message.threadId, event.seq, message.id])
    for json in later {
      let event = try decoded(EventFrame.self, json)
      switch event.payload {
      case .messageBlock(let change): try put(change, event, db)
      case .vaultSaved(let saved): try show(saved.chip, in: message.id, db)
      default: break
      }
    }
  }

  // MARK: The vault

  /// What a message shows of an item that stood in it.
  private func show(_ chip: VaultChip, in message: MessageId, _ db: Database) throws {
    guard
      let row = try String.fetchOne(
        db, sql: "SELECT opened(json) FROM messages WHERE id = ?", arguments: [message])
    else { return }
    var record = try decoded(MessageRecord.self, row)
    record.chips = (record.chips ?? []).filter { $0.item != chip.item } + [chip]
    try db.execute(
      sql: "UPDATE messages SET json = sealed(?) WHERE id = ?",
      arguments: [try encoded(record), message])
  }

  /// An item has another name, or it is gone and nothing here says any more what it was.
  private func rename(_ item: ItemId, to chip: VaultChip?, _ db: Database) throws {
    func after(_ chips: [VaultChip]) -> [VaultChip] {
      chips.compactMap { $0.item == item ? chip : $0 }
    }
    for row in try String.fetchAll(
      db, sql: "SELECT opened(json) FROM messages WHERE instr(opened(json), ?)", arguments: [item])
    {
      var record = try decoded(MessageRecord.self, row)
      record.chips = record.chips.map(after)
      try db.execute(
        sql: "UPDATE messages SET json = sealed(?) WHERE id = ?",
        arguments: [try encoded(record), record.id])
    }
    for row in try String.fetchAll(
      db,
      sql: "SELECT opened(json) FROM cards WHERE kind = 'notice' AND instr(opened(json), ?)",
      arguments: [item])
    {
      var card = try decoded(CardRecord.self, row)
      guard case .notice(var notice) = card.body else { continue }
      notice.chips = notice.chips.map(after)
      card.body = .notice(notice)
      try db.execute(
        sql: "UPDATE cards SET json = sealed(?) WHERE id = ?",
        arguments: [try encoded(card), card.id])
    }
  }

  // MARK: Rows

  func put(_ thread: ThreadRecord, _ db: Database) throws {
    try db.execute(
      sql: "INSERT OR REPLACE INTO threads (id, json) VALUES (?, sealed(?))",
      arguments: [thread.id, try encoded(thread)])
  }

  func put(_ message: MessageRecord, seq: Int?, _ db: Database) throws {
    try db.execute(
      sql: """
        INSERT OR REPLACE INTO messages (id, thread_id, position, seq, role, client_op_id, run_id, json)
        VALUES (?, ?, ?, ?, ?, ?, ?, sealed(?))
        """,
      arguments: [
        message.id, message.threadId, position(message.id), seq, message.role.rawValue,
        message.clientOpId, message.runId, try encoded(message),
      ])
    if let run = message.runId, message.guest != nil || message.beside == true {
      try db.execute(
        sql: """
          INSERT INTO asides (run_id, thread_id, bot) VALUES (?, ?, sealed(?))
          ON CONFLICT (run_id) DO UPDATE SET bot = coalesce(excluded.bot, bot)
          """, arguments: [run, message.threadId, message.guest])
    }
    if let op = message.clientOpId {
      // The daemon's own copy takes the place of the one that waited here.
      try removeWaiting(where: "client_op_id = ?", [op], areSent: true, db)
    }
  }

  /// A block of a message that is still being written. Its record comes at the end, or came at the start.
  private func put(_ change: MessageBlockDone, _ event: EventFrame, _ db: Database) throws {
    let row = try String.fetchOne(
      db, sql: "SELECT opened(json) FROM messages WHERE id = ?", arguments: [change.messageId])
    var message: MessageRecord
    if let row {
      message = try decoded(MessageRecord.self, row)
    } else if let threadId = event.threadId {
      message = MessageRecord(
        id: change.messageId, threadId: threadId, role: .bot, source: .bot, blocks: [],
        origin: .agent, createdAt: event.at)
    } else {
      return
    }
    while message.blocks.count <= change.blockIndex {
      message.blocks.append(.text(TextBlock(text: "")))
    }
    message.blocks[change.blockIndex] = change.block
    try put(message, seq: event.seq, db)
  }

  func put(_ card: CardRecord, seq: Int?, _ db: Database) throws {
    try db.execute(
      sql: """
        INSERT INTO cards (id, thread_id, position, seq, kind, state, json)
        VALUES (?, ?, ?, ?, ?, ?, sealed(?))
        ON CONFLICT (id) DO UPDATE SET state = excluded.state, json = excluded.json, kind = excluded.kind
        """,
      arguments: [
        card.id, card.threadId, position(card.id), seq, card.kind, card.state.rawValue,
        try encoded(card),
      ])
    if card.state != .open {
      try db.execute(sql: "DELETE FROM half_written WHERE card_id = ?", arguments: [card.id])
      try db.execute(
        sql: "DELETE FROM outbox WHERE card_id = ? AND state = 'accepted'", arguments: [card.id])
      try db.execute(
        sql: "UPDATE outbox SET state = 'expired' WHERE card_id = ? AND state = 'held'",
        arguments: [card.id])
      // One that has not left yet was signed for an answer that another device gave first (L35, rule 24).
      try db.execute(
        sql: "DELETE FROM outbox WHERE card_id = ? AND kind = 'decision' AND state = 'queued'",
        arguments: [card.id])
    }
  }

  private func put(_ bot: BotRecord, _ index: Int, _ db: Database) throws {
    try db.execute(
      sql: "INSERT OR REPLACE INTO bots (slug, position, json) VALUES (sealed(?), ?, sealed(?))",
      arguments: [bot.slug, index, try encoded(bot)])
  }

  private func put(
    _ change: RunStateChanged, in thread: ThreadId, since start: Millis, seq: Int, _ db: Database
  ) throws {
    try db.execute(
      sql: """
        INSERT INTO runs (id, thread_id, state, needs, reason, until_at, started_at, seq)
        VALUES (?, ?, ?, ?, sealed(?), ?, ?, ?)
        ON CONFLICT (id) DO UPDATE SET state = excluded.state, needs = excluded.needs, reason = excluded.reason,
          until_at = excluded.until_at, seq = excluded.seq
        """,
      arguments: [
        change.runId, thread, change.state.rawValue, change.needs?.rawValue, change.reason,
        change.until, start, seq,
      ])
    if ![.queued, .running, .needsOwner].contains(change.state) {
      // There is nothing left to stop.
      try db.execute(
        sql:
          "DELETE FROM outbox WHERE kind = 'cancel' AND state != 'sending' AND instr(opened(route), ?)",
        arguments: [change.runId])
    }
  }

  // MARK: Removal

  /// Takes the content of every id out of mirror, composer, outbox and files. A thread takes all it holds with it.
  private func remove(refs: [String], seqs: [Int], _ db: Database) throws {
    try dropLists(db)
    for seq in seqs {
      try db.execute(
        sql: "UPDATE events SET type = 'purged', json = NULL WHERE seq = ?", arguments: [seq])
    }
    guard !refs.isEmpty else { return }
    let purged = Set(refs)
    try Self.changeKept(db) { views in
      views.removeAll { !purged.isDisjoint(with: [$0.id, $0.threadId, $0.cardId]) }
    }
    // The daemon names a file in words of its own, for its digest would still tell what it was. So the files are those
    // that the rows here name.
    var gone: Set<String> = []
    for ref in refs {
      gone.formUnion(try filesNamed(where: ref, db))
      for (table, column) in [
        ("threads", "id"), ("messages", "id"), ("messages", "thread_id"), ("cards", "id"),
        ("cards", "thread_id"), ("drafts", "id"), ("drafts", "card_id"), ("runs", "thread_id"),
        ("composer", "thread_id"), ("half_written", "card_id"), ("half_written", "thread_id"),
        ("history", "thread_id"), ("asides", "thread_id"), ("views", "id"), ("views", "thread_id"),
      ] { try db.execute(sql: "DELETE FROM \(table) WHERE \(column) = ?", arguments: [ref]) }
      // An act that this message had ordered stays, as on the Mac. It only forgets which message that was.
      try db.execute(
        sql: """
          UPDATE events SET json = sealed(json_set(
            json_remove(opened(json), '$.payload.receipt'), '$.payload.ordered.messageId', ''))
          WHERE type = 'action.state' AND thread_id != ?1
            AND opened(json) ->> '$.payload.ordered.messageId' = ?1
          """, arguments: [ref])
      try db.execute(
        sql:
          "UPDATE events SET type = 'purged', json = NULL WHERE thread_id = ? OR instr(opened(json), ?)",
        arguments: [ref, ref])
      try removeWaiting(
        where: "thread_id = ? OR card_id = ? OR client_op_id = ? OR instr(opened(body), ?)",
        [ref, ref, ref, ref], db)
      try db.execute(
        sql: "DELETE FROM owner_state WHERE key = ? OR key = ?",
        arguments: ["unsent:\(ref)", "read:\(ref)"])
      try dropFromVault(ref, db)
    }
    gone.formUnion(try gone.flatMap { try partners(of: $0, db) })
    let named = try filesNamed(where: nil, db)
    let free = gone.subtracting(named)
    for sha in free {
      try db.execute(sql: "DELETE FROM uploads WHERE sha256 = ?", arguments: [sha])
    }
    try forgetOriginals(free, db)
    db.afterNextTransaction { [files, gone] _ in files.purge(gone: gone, named: named) }
  }

  /// The digests in what belongs to this id, or in all that is here, each with the other one of a picture and its copy.
  private func filesNamed(where ref: String?, _ db: Database) throws -> Set<String> {
    var names: Set<String> = []
    for (columns, filter) in [
      ("opened(json), NULL FROM messages", "id = ?1 OR thread_id = ?1"),
      ("opened(json), NULL FROM cards", "id = ?1 OR thread_id = ?1"),
      ("opened(json), NULL FROM drafts", "id = ?1 OR card_id = ?1"),
      ("opened(json), opened(other) FROM composer", "thread_id = ?1"),
      ("opened(body), NULL FROM outbox", "thread_id = ?1 OR card_id = ?1 OR client_op_id = ?1"),
    ] {
      let rows = try Row.fetchCursor(
        db, sql: "SELECT \(columns)" + (ref == nil ? "" : " WHERE \(filter)"),
        arguments: ref.map { [$0] } ?? [])
      while let row = try rows.next() {
        for case let text? in [row[0] as String?, row[1]] {
          // A digest stands between two quotation marks.
          for word in text.split(separator: "\"") where word.utf8.count == 64 {
            if word.utf8.allSatisfy({ (48...57).contains($0) || (97...102).contains($0) }) {
              names.insert(String(word))
            }
          }
        }
      }
    }
    return names.union(try names.flatMap { try partners(of: $0, db) })
  }

  /// Words went out of a view that stays. The copy here has them still, under the same revision, so it goes and is read
  /// again when somebody looks at it. What else is named comes as an event of its own.
  private func drop(reworded ids: [String], _ db: Database) throws {
    if !ids.isEmpty { try dropLists(db) }
    for id in ids { try db.execute(sql: "DELETE FROM views WHERE id = ?", arguments: [id]) }
    // The name that the owner gave it may be among them. The list is read again after this.
    let gone = Set(ids)
    try Self.changeKept(db) { $0.removeAll { gone.contains($0.id) } }
  }

  /// A daemon under another key counts from another number. The one that came back from a backup has not heard yet what
  /// this device knows was removed, and any other is not told.
  func take(over move: Move, as pairing: PairingId, _ db: Database) throws {
    try dropMirror(db)
    try dropLists(db)
    // What the Mac before has of files, this one has not.
    try db.execute(
      sql: """
        DELETE FROM kept_views; DELETE FROM house; DELETE FROM permissions; DELETE FROM uploads;
        """)
    // What lies here of the vault was sealed for a key of this device that ends with the earlier pairing.
    try dropVault(db)
    if move.isProven { try endEpoch(db) } else { try keepOnlyWords(db) }
    try db.execute(
      sql: """
        UPDATE link SET pairing = ?, device = ?, epoch = ?, last_seq = 0, state_seq = 0, ledger_n = 0,
          next_expected_at = NULL, last_contact = NULL, paused = 0, needs_snapshot = 1, needs_ledger = ?, inbox = NULL
        """, arguments: [pairing, move.device, move.epoch, move.isProven])
  }

  /// After a restore nothing goes out by itself but what ends a permission, and a decision never again. A message that the earlier daemon had taken
  /// may be missing from the backup, so it waits too, until a daemon says that it has it.
  private func endEpoch(_ db: Database) throws {
    try db.execute(
      sql: """
        DELETE FROM uploads;
        UPDATE outbox SET state = 'held' WHERE state = 'accepted' AND kind = 'message';
        UPDATE outbox SET state = 'expired'
        WHERE kind IN ('decision', 'denial') AND state IN ('queued', 'sending');
        DELETE FROM outbox WHERE kind = 'opening';
        UPDATE outbox SET state = 'held' WHERE state IN ('queued', 'sending') AND kind != 'revoke';
        """)
    try dropLists(db)
    // Of a view it can have another one under the same revision or an earlier one.
    try db.execute(sql: "DELETE FROM views; DELETE FROM kept_views")
    // The daemon counts from an earlier number again, so what it has now may be anything.
    for thread in try String.fetchAll(db, sql: "SELECT thread_id FROM composer") {
      var composer = try XinuStore.composer(thread, db)
      composer.baseRev = 0
      composer.otherRev = composer.other.map { _ in 0 }
      composer.dirty = !composer.text.isEmpty
      try putComposer(composer, thread, db)
    }
  }
}

/// What the daemon can send again.
func dropMirror(_ db: Database) throws {
  for table in [
    "threads", "events", "messages", "cards", "bots", "drafts", "owner_state", "runs",
    "actions", "history", "asides",
  ] { try db.execute(sql: "DELETE FROM \(table)") }
}

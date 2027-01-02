#if DEBUG
  import Foundation
  import XinuProtocol

  /// Something that went from a message or a file to the vault, and its words. The list of the vault is in `FakeVault`.
  struct FakeItem: Sendable {
    var chip: VaultChip
    let words: String
    let at: Date

    var standIn: String {
      let ending = chip.hint.ending.map { " ending \($0)" } ?? ""
      return "[vault: \(chip.title)\(ending)\(chip.hint.doubtful == true ? ", end in doubt" : "")]"
    }
  }

  /// The taps on a chip, as `daemon/src/gateway/routes/vault.ts` answers them.
  extension FakeDaemon {
    private typealias TextRange = XinuProtocol.TextRange
    public static let undoMinutes = 10.0
    /// The daemon's sentence after that time.
    public static let undoIsOver =
      "The 10 minutes to undo this are over, and it stays in the vault. "
      + "Send the words again and undo that."

    /// A message of the owner in which something was found: `words` lie in the vault, and the chip stands in their place.
    @discardableResult
    public func say(
      _ text: String, hiding words: String, as chip: VaultChip, in thread: ThreadId,
      at date: Date? = nil
    ) -> MessageId {
      keep(words, as: chip, at: date)
      let id = id("msg", at: date)
      add(
        message: MessageRecord(
          id: id, threadId: thread, role: .owner, source: .owner,
          blocks: [.text(hidden(text, words, chip))], origin: .owner,
          chips: [chip], createdAt: (date ?? now()).millis))
      return id
    }

    /// Something that was found in a file, whose line then has this chip.
    @discardableResult
    public func keep(_ words: String, as chip: VaultChip, at date: Date? = nil) -> VaultChip {
      let item = FakeItem(chip: chip, words: words, at: date ?? now())
      chipped[chip.item] = item
      return chip
    }

    private func hidden(_ text: String, _ words: String, _ chip: VaultChip) -> TextBlock {
      let item = FakeItem(chip: chip, words: words, at: now())
      let place = (text as NSString).range(of: words)
      return TextBlock(
        text: (text as NSString).replacingCharacters(in: place, with: item.standIn),
        inputKind: .typed,
        ranges: [
          TextRange(
            start: place.location, end: place.location + item.standIn.utf16.count, kind: .vault,
            item: item.chip.item)
        ])
    }

    /// Nil for any other route.
    func vaulted(_ words: [String], _ body: Data) throws -> Data? {
      switch (words[0], words[1], words.last ?? "") {
      case ("vault", "save", _):
        return try json(save(read(VaultSaveRequest.self, body)))
      case ("vault", "items", "put-back"):
        let request = try read(VaultPutBackRequest.self, body)
        guard let item = chipped[words[2]] else { throw refusal(.notFound) }
        guard now().timeIntervalSince(item.at) < Self.undoMinutes * 60 else {
          throw Refusal(.needsDevice, Self.undoIsOver)
        }
        if let message = request.messageId {
          try replace(item, in: message, with: item.words, as: .keptPlain)
        } else if let card = request.cardId {
          update(card) {
            guard case .notice(var notice) = $0.body else { return }
            notice.chips?.removeAll { $0.item == item.chip.item }
            if notice.chips?.isEmpty == true { $0.state = .resolved }
            $0.body = .notice(notice)
          }
        }
        drop(item, .putBack)
        return try json(VaultPutBackAnswer())
      case ("vault", "items", "edge"):
        let request = try read(VaultEdgeRequest.self, body)
        guard var item = chipped[words[2]] else { throw refusal(.notFound) }
        guard item.chip.hint.edge != nil else { throw refusal(.conflict) }
        let before = item
        item.chip.hint.doubtful = nil
        item.chip.hint.reads = .init(rawValue: request.reads.rawValue)
        if let message = request.messageId {
          try replace(before, in: message, with: item.standIn, as: .vault, still: item.chip)
        }
        chipped[words[2]] = item
        append(.vaultChanged(VaultChanged(chip: item.chip, version: 1)), in: nil)
        return try json(VaultPutBackAnswer())
      case ("vault", "items", "forget"):
        guard let item = chipped[words[2]] else { throw refusal(.notFound) }
        for message in messages
        where message.chips?.contains(where: { $0.item == words[2] }) == true {
          try replace(item, in: message.id, with: "[vault: removed]", as: .vault)
        }
        drop(item, .forgotten)
        return try json(VaultForgetAnswer(tombstoneId: id("tmb")))
      default: return nil
      }
    }

    private func save(_ request: VaultSaveRequest) throws -> VaultSaveAnswer {
      guard let message = messages.first(where: { $0.id == request.messageId }),
        case .text(let block)? = message.blocks.first
      else { throw refusal(.notFound) }
      guard message.chips?.isEmpty != false else { throw refusal(.conflict) }
      let chip = VaultChip(item: id("itm"), kind: .note, title: "Note", hint: VaultHint())
      keep(block.text, as: chip)
      rewrite(message.id, hidden(block.text, block.text, chip), [chip])
      append(
        .vaultSaved(VaultSaved(chip: chip, version: 1, how: .new, messageId: message.id)),
        in: message.threadId)
      return VaultSaveAnswer(messageId: message.id, item: chip.item)
    }

    private func replace(
      _ item: FakeItem, in message: MessageId, with words: String, as kind: TextRange.Kind,
      still chip: VaultChip? = nil
    ) throws {
      guard case .text(var block)? = messages.first(where: { $0.id == message })?.blocks.first,
        let range = block.ranges?.first(where: { $0.item == item.chip.item })
      else { throw refusal(.notFound) }
      block.text = (block.text as NSString).replacingCharacters(
        in: NSRange(location: range.start, length: range.end - range.start), with: words)
      block.ranges = [
        TextRange(
          start: range.start, end: range.start + words.utf16.count, kind: kind, item: chip?.item)
      ]
      if let chip { rewrite(message, block, [chip]) } else { rewrite(message, block) }
    }

    private func drop(_ item: FakeItem, _ why: VaultRemoved.Why) {
      chipped[item.chip.item] = nil
      append(.vaultRemoved(VaultRemoved(item: item.chip.item, why: why)), in: nil)
    }
  }
#endif

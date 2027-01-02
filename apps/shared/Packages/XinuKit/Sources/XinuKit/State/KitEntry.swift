import XinuProtocol

/// An entry that is there already: a form whose button changes a row that has a name.
extension KitModel {
  /// What stands in the fields of such a form, in one line. Nil where the form begins a new entry.
  func entry(_ form: SectionBlock, _ clock: Clock) -> String? {
    let parts = blocks(form.blocks)
    let changes = parts.contains { part in
      guard case .button(let button) = part, let record = action(button.action)?.does.record
      else { return false }
      return record.op == .set && record.row != nil
    }
    return changes ? parts.compactMap { said($0, clock) }.nonEmpty?.joined(separator: " · ") : nil
  }

  private func said(_ control: Block, _ clock: Clock) -> String? {
    let words: String? =
      switch control {
      case .slider(let block): block.said(state[block.id]?.double ?? block.value, clock)
      case .stepper(let block):
        clock.amount(state[block.id]?.double ?? Double(block.value), unit: block.unit)
      case .choice(let block):
        (block.options ?? []).map { KitOption($0) }.filter { picked(block).contains($0.id) }
          .map(\.title).joined(separator: ", ")
      case .picker(let block):
        (state[block.id]?.said ?? block.value).map { value in
          (block.options ?? []).map { KitOption($0) }.first { $0.id == value }?.title
            ?? clock.long(clock.stamp(value))
        }
      case .field(let block): state[block.id]?.said ?? block.value
      default: nil
      }
    return words?.isEmpty == true ? nil : words
  }
}

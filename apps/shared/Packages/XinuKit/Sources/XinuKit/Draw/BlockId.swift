import XinuProtocol

extension Block {
  /// The blocks that this one places.
  var inside: [BlockId] {
    switch self {
    case .section(let block): block.blocks
    case .columns(let block): block.blocks
    case .tabs(let block): block.tabs.flatMap(\.blocks)
    case .strip(let block): block.blocks
    default: []
    }
  }
}

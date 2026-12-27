import XinuSync

/// What a window beside the main one, the item in the menu bar and the quick question may show now.
public enum WindowSession: Sendable {
  /// Nothing, and it comes back.
  case rest
  /// Nothing, and what was here belongs to a pairing that is over.
  case forget
  case open(Workspace)

  @MainActor public init(_ client: Client) {
    switch client.phase {
    case .starting, .locked, .broken: self = .rest
    case .unpaired, .removing, .notRemoved: self = .forget
    case .open(let workspace):
      self =
        client.isCovered || client.offering != nil || client.pairing != nil
        ? .rest : .open(workspace)
    }
  }
}

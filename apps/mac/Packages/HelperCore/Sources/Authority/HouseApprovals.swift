/// The keys whose signature opens a way into the home, for the program that speaks with the things there
/// (`daemon/src/house/local/authority.ts`). A key counts here as it counts for everything else that the owner signs.
public struct HouseApprovals: Encodable, Sendable, Equatable {
  public struct Key: Encodable, Sendable, Equatable {
    public let id: String
    public let device: String
    public let pub: String
  }
  public let epoch: Int
  public let keys: [Key]

  public init(_ state: HelperState) {
    // Without an epoch nobody has paired here yet, and no signature is of the epoch zero.
    epoch = state.epoch ?? 0
    keys =
      state.epoch == nil
      ? []
      : state.keys.keys.sorted().compactMap { id in
        (try? AuthorityVerifier.key(id, state)).map {
          Key(id: id, device: $0.deviceId, pub: $0.pub)
        }
      }
  }
}

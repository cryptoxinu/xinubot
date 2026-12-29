#if DEBUG
  import Foundation
  import XinuProtocol

  /// Which phones may say where they are, and what they said.
  public struct FakeOwnerPlace: Sendable {
    public var phones: Set<DeviceId> = []
    public fileprivate(set) var answers: [PlaceAnswer] = []

    public init() {}
  }

  extension FakeDaemon {
    /// As `daemon/src/gateway/routes/place.ts`.
    func answerOwnerPlace(
      _ method: String, _ words: [String], _ fields: JSONObject, _ body: Data, _ device: DeviceId
    ) throws -> Data {
      if words.first == "place" {
        ownerPlace.answers.append(try JSONDecoder().decode(PlaceAnswer.self, from: body))
        return Data("{}".utf8)
      }
      switch method {
      case "PUT":
        guard case .ownerPlace = try owner(fields, [.ownerPlace], device) else {
          throw refusal(.approvalMismatch)
        }
        ownerPlace.phones.insert(device)
      case "DELETE": ownerPlace.phones = []
      default: break
      }
      return try JSONEncoder().encode(OwnerPlaceView(phones: ownerPlace.phones.sorted()))
    }

    /// Asks as the bot does. Five seconds later it goes on without the phone.
    public func askPlace(_ id: String, for purpose: PlacePurpose) {
      let at = now().millis
      say(
        LiveFrame(
          at: at,
          payload: .placeAsked(
            PlaceAsked(
              askId: id, runId: "run_01JZ0000000000000000000001", purpose: purpose, revision: 1,
              until: at + 5000))))
    }
  }
#endif

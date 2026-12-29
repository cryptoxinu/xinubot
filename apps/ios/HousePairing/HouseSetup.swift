import Foundation
import MatterSupport
import XinuShared

/// The system takes a new device in, gives it the network of the home, and asks this for the choices. No password comes by
/// here, and no key is made: all that is handed on is the code of the pairing window that the system opened (R-466).
final class HouseSetup: MatterAddDeviceExtensionRequestHandler {
  typealias Base = MatterAddDeviceExtensionRequestHandler

  // Nothing here calls `super`: Apple's page says not to.

  /// Who made it is looked at by the server, which also says when it could not tell.
  override func validateDeviceCredential(_ credential: Base.DeviceCredential) async throws {}

  override func selectWiFiNetwork(from found: [Base.WiFiScanResult]) async throws
    -> Base.WiFiNetworkAssociation
  { .defaultSystemNetwork }

  override func selectThreadNetwork(from found: [Base.ThreadScanResult]) async throws
    -> Base.ThreadNetworkAssociation
  { .defaultSystemNetwork }

  override func commissionDevice(
    in home: MatterAddDeviceRequest.Home?, onboardingPayload: String, commissioningID: UUID
  ) async throws {
    guard let drop = SharedFolder.standard?.pairing else { throw PairingDrop.Failure.nobodyWaits }
    try await drop.hand(onboardingPayload)
  }

  override func rooms(in home: MatterAddDeviceRequest.Home?) async -> [MatterAddDeviceRequest.Room]
  { [] }

  /// The owner names it in Rooms, on the page that comes after this one.
  override func configureDevice(named name: String, in room: MatterAddDeviceRequest.Room?) async {}
}

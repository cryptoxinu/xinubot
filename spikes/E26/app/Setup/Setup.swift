import Foundation
import MatterSupport

/// The system takes the device in and calls this for the choices. It never gets a password, and it makes no key: all it
/// hands on is the code of the pairing window that the system opened (Q4).
final class Setup: MatterAddDeviceExtensionRequestHandler {
  typealias Base = MatterAddDeviceExtensionRequestHandler

  // Nothing here calls `super`: Apple's page says not to.

  override func validateDeviceCredential(_ credential: Base.DeviceCredential) async throws {
    Shared.note("Q2  the device showed its maker's certificate")
  }

  override func selectWiFiNetwork(from found: [Base.WiFiScanResult]) async throws
    -> Base.WiFiNetworkAssociation
  {
    Shared.note("Q2  Wi-Fi: \(found.count) networks seen, the system's own taken")
    return .defaultSystemNetwork
  }

  override func selectThreadNetwork(from found: [Base.ThreadScanResult]) async throws
    -> Base.ThreadNetworkAssociation
  {
    let networks = Set(found.map(\.extendedPANID)).count
    Shared.note("Q3  Thread: \(networks) networks seen, the system's own taken")
    return .defaultSystemNetwork
  }

  override func commissionDevice(
    in home: MatterAddDeviceRequest.Home?, onboardingPayload: String, commissioningID: UUID
  ) async throws {
    let form = onboardingPayload.hasPrefix("MT:") ? "the text of a square" : "digits"
    Shared.note("Q4  the system gave a code: \(form)")
    do {
      try await Desk(Shared.desk).add(code: onboardingPayload)
      Shared.note("Q4  the host has it")
    } catch {
      Shared.note("Q4  the host does not have it: \(type(of: error))")
      throw error
    }
  }

  override func rooms(in home: MatterAddDeviceRequest.Home?) async -> [MatterAddDeviceRequest.Room]
  {
    []
  }

  override func configureDevice(named name: String, in room: MatterAddDeviceRequest.Room?) async {
    Shared.note("Q2  the system asked for a name and passed it on")
  }
}

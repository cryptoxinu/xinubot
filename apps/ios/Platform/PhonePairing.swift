import Foundation
import MatterSupport
import XinuRooms
import XinuShared

/// Takes in a new device with the pages of the system, and gives its code to the server (L92f). This app is no controller
/// of it and holds nothing of it afterwards.
struct PhonePairing: NewDevices {
  let drop: PairingDrop
  /// Shows the pages of the system. A test has its own.
  var show: @MainActor () async throws -> Void = {
    // One home app without homes: the system then asks neither for a home nor for a room.
    try await MatterAddDeviceRequest(topology: .init(ecosystemName: "Xinu Bot", homes: []))
      .perform()
  }

  /// Nil in a build without `pairing.yml`, which is every build until the trial on a real phone (E26) was passed.
  static var ofThisBuild: PhonePairing? {
    guard Bundle.main.object(forInfoDictionaryKey: "XinuHousePairing") as? Bool == true,
      MatterAddDeviceRequest.isSupported, let folder = SharedFolder.standard
    else { return nil }
    return PhonePairing(drop: folder.pairing)
  }

  func take(_ add: @escaping @MainActor (String) async -> Bool) async throws {
    try drop.open()
    defer { try? drop.clear() }
    let waiting = Task { [drop] in
      while !Task.isCancelled {
        if let code = try drop.take() {
          return try drop.end(await add(code) ? .added : .failed)
        }
        try await Task.sleep(for: PairingDrop.pause)
      }
    }
    defer { waiting.cancel() }
    try await show()
  }
}

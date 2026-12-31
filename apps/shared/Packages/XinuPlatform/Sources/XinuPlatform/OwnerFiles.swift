import Foundation
import XinuProtocol

/// Only the app on the chosen Mac can turn its opaque references into bytes.
public protocol OwnerFiles: Sendable {
  func answer(_ request: MacFileRequest, device: DeviceId) async -> (MacFileAnswer, Data?)
}

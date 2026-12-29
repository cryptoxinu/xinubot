import Foundation
import XinuPlatform
import XinuProtocol
import XinuSigning
import XinuStore

extension Daemon {
  /// Called from either live line. A locked Mac needs no mirror of the conversation.
  func answerFiles(_ request: MacFileRequest, using files: (any OwnerFiles)?) async {
    guard let files else { return }
    var (answer, bytes) = await files.answer(request, device: deviceId)
    if let data = bytes, request.what == .send, answer.reason == nil {
      let name = "picked-\(UUID().uuidString)"
      do {
        let digest = sha256Hex(data)
        try await upload(.memory(data), as: digest, name: name) { _ in }
        answer.blob = digest
      } catch {
        answer.reason = .failed
      }
      await transport.endUpload(name)
    }
    // An expired question has no listener. Never queue file answers for a later connection.
    let _: JSONObject? = try? await call("POST", "/files/answers", answer)
  }
}

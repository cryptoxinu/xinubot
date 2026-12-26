import Foundation
import Security
import XPC

/// Where the program lies that sent this very message, read from the audit token of the message itself.
public func programPath(of message: xpc_object_t) -> String? {
  var code: SecCode?
  var still: SecStaticCode?
  var url: CFURL?
  guard SecCodeCreateWithXPCMessage(message, [], &code) == errSecSuccess, let code,
    SecCodeCopyStaticCode(code, [], &still) == errSecSuccess, let still,
    SecCodeCopyPath(still, [], &url) == errSecSuccess,
    let path = (url as URL?)?.path(percentEncoded: false)
  else { return nil }
  return path.hasSuffix("/") ? String(path.dropLast()) : path
}

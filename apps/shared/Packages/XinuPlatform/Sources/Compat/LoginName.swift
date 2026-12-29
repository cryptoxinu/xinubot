import SwiftUI

/// The name of a login for a site. It can be read while it is typed, because a wrong letter is seen nowhere else. For as long
/// as the screen of an iPhone is recorded or mirrored it is dots, as the password always is. A single screenshot can have
/// it: only whoever holds the phone takes one. On a Mac the sheet asks the system to leave its window out, and whether this
/// macOS does so is not measured (`DeviceFacts.picturesThatShow`).
public struct LoginNameField: View {
  @Binding private var text: String
  private let prompt: Text
  private let label: Text
  #if os(iOS)
    @Environment(\.isSceneCaptured) private var isCaptured
  #else
    private let isCaptured = false
  #endif

  public init(text: Binding<String>, prompt: Text, label: Text) {
    _text = text
    self.prompt = prompt
    self.label = label
  }

  public var body: some View {
    Group {
      if isCaptured {
        SecureField(text: $text, prompt: prompt) { label }
      } else {
        TextField(text: $text, prompt: prompt) { label }
      }
    }
    .loginEntry(.username)
  }
}

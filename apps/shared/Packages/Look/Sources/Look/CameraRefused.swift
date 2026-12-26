import SwiftUI

/// The camera of the platform says with it that it may not look.
public struct CameraRefused: PreferenceKey {
  public static let defaultValue = false
  public static func reduce(value: inout Bool, nextValue: () -> Bool) {
    value = value || nextValue()
  }
}

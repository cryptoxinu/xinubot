#if DEBUG
  import Foundation

  /// What time it is for the invented talks. A picture of a whole page looks the same each day only when this does.
  public enum SampleTime {
    @TaskLocal public static var now: @Sendable () -> Date = { Date() }
  }
#endif

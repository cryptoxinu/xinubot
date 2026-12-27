/// "60%": in both apps without a space, so that the number and its sign never part at the end of a line.
public enum Percent {
  public static func words(_ hundredths: Int) -> String { "\(hundredths)%" }
  /// 1 is all of it.
  public static func words(part: Double) -> String { words(Int((part * 100).rounded())) }
}

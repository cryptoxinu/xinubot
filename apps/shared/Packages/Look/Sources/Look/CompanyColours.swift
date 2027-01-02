/// The grounds behind the letters of the companies of models, as 0xRRGGBB. White has 4.5 to 1 on each of them, and no two
/// companies share one: ChatGPT and Claude begin with the same letter.
public enum CompanyColours {
  public static let known: [String: UInt32] = [
    "claude": 0x735C1A, "openai": 0x337354, "ambient": 0x2B669E, "google": 0x9E2E4D,
  ]
  /// Also for an address of the owner's own, whatever its name.
  public static let anyOther: UInt32 = 0x545C6B
}

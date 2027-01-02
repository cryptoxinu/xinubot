/// What `xinu-docs` is asked, as far as it needs to know: the parameters of `docs.start` in the JSON that Xinu Host passes on.
/// It has a form of its own, so that the program that opens files from outside carries nothing of the protocol. The closed
/// sandbox would not let it load a framework that lies beside it either.
public struct StepAsk: Decodable, Sendable {
  public enum Op: String, Decodable, Sendable { case render, read, ocr, print, rebuild }
  public enum Form: String, Decodable, Sendable { case raw, png }
  /// A place on a page as it is seen, each side from 0 to 1 with 0 at the upper left.
  public struct Area: Codable, Equatable, Sendable {
    public let left: Double
    public let top: Double
    public let right: Double
    public let bottom: Double
    public init(left: Double, top: Double, right: Double, bottom: Double) {
      (self.left, self.top, self.right, self.bottom) = (left, top, right, bottom)
    }
  }
  public struct Page: Decodable, Sendable {
    /// Which of the files, from 0.
    public let file: Int
    /// From 1.
    public let page: Int
    public let turn: Int?
    /// What `rebuild` paints over in black.
    public let areas: [Area]?
  }
  public let op: Op
  public let files: [String]
  public let pages: [Page]?
  public let dpi: Int?
  public let edge: Int?
  public let form: Form?
  public let languages: [String]?
  /// Whether `read` also says where each word stands.
  public let places: Bool?
}

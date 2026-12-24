import Foundation

/// Q9: five made-up papers. The card numbers are the ones their schemes publish for tests, the passport lines are the
/// specimen of ICAO 9303 and a second one with the same made-up state.
public struct Specimen: Identifiable, Sendable {
  public enum Looked: Sendable, Equatable {
    case card(number: String, date: String)
    case passport(number: String, expires: String)
  }
  public let id: String
  public let lines: [String]
  public let looked: Looked

  public static let all: [Specimen] = [
    Specimen(id: "Card 1", lines: ["TEST BANK", "4111 1111 1111 1111", "VALID THRU 09/31", "A SPECIMEN"], looked: .card(number: "4111111111111111", date: "09/31")),
    Specimen(id: "Card 2", lines: ["TEST BANK", "5555 5555 5555 4444", "VALID THRU 11/30", "B SPECIMEN"], looked: .card(number: "5555555555554444", date: "11/30")),
    Specimen(id: "Card 3", lines: ["TEST BANK", "3782 822463 10005", "VALID THRU 04/32", "C SPECIMEN"], looked: .card(number: "378282246310005", date: "04/32")),
    Specimen(
      id: "Passport 1",
      lines: ["P<UTOERIKSSON<<ANNA<MARIA<<<<<<<<<<<<<<<<<<<", "L898902C36UTO7408122F1204159ZE184226B<<<<<10"],
      looked: .passport(number: "L898902C3", expires: "120415")),
    Specimen(
      id: "Passport 2",
      lines: ["P<UTOSPECIMEN<<OTTO<<<<<<<<<<<<<<<<<<<<<<<<<", secondLine(number: "X12345670", born: "800101", expires: "310930")],
      looked: .passport(number: "X12345670", expires: "310930")),
  ]

  static func secondLine(number: String, born: String, expires: String) -> String {
    let personal = String(repeating: "<", count: 14)
    let head = "\(number)\(checkDigit(number))"
    let dates = (born: "\(born)\(checkDigit(born))", expires: "\(expires)\(checkDigit(expires))")
    let all = checkDigit(head + dates.born + dates.expires + personal + "<")
    return "\(head)UTO\(dates.born)M\(dates.expires)\(personal)<\(all)"
  }
}

/// The check digit of ICAO 9303: weights 7, 3, 1.
public func checkDigit(_ text: String) -> Int {
  let weights = [7, 3, 1]
  return text.enumerated().reduce(0) { sum, next in
    let (n, sign) = next
    let value = sign == "<" ? 0 : (sign.wholeNumberValue ?? Int(sign.asciiValue ?? 55) - 55)
    return sum + value * weights[n % 3]
  } % 10
}

public func passesLuhn(_ digits: String) -> Bool {
  let values = digits.compactMap(\.wholeNumberValue)
  guard values.count == digits.count, (12...19).contains(values.count) else { return false }
  return values.reversed().enumerated().reduce(0) { sum, next in
    let (n, d) = next
    return sum + (n % 2 == 0 ? d : (d > 4 ? 2 * d - 9 : 2 * d))
  } % 10 == 0
}

/// What code makes of the lines a text reader gave, without knowing the specimen.
public struct Found: Sendable, Equatable {
  public var cardNumber: String?
  public var cardDate: String?
  public var passportNumber: String?
  public var passportExpires: String?

  public init(lines: [String]) {
    for line in lines {
      let packed = line.filter { !$0.isWhitespace }
      if packed.allSatisfy(\.isNumber), passesLuhn(packed) { cardNumber = packed }
      if let date = line.firstMatch(of: /\b(0[1-9]|1[0-2])\s?\/\s?(\d\d)\b/) { cardDate = "\(date.1)/\(date.2)" }
      readMachineLine(packed.uppercased().replacing("«", with: "<<"))
    }
  }

  /// The places of the line are fixed, so a reader's 0 in the letters of the state and its O in a date are put right.
  /// The number may hold both signs and is left as read: its check digit decides.
  private mutating func readMachineLine(_ line: String) {
    guard let m = line.firstMatch(of: /([A-Z0-9<]{9})([0-9O])[A-Z0<]{3}([0-9O]{6})([0-9O])[MF<]([0-9O]{6})([0-9O])/) else { return }
    let number = String(m.1)
    let digits = [m.2, m.3, m.4, m.5, m.6].map { part in String(part.map { $0 == "O" ? "0" : $0 }) }
    guard checkDigit(number) == Int(digits[0]), checkDigit(digits[1]) == Int(digits[2]), checkDigit(digits[3]) == Int(digits[4])
    else { return }
    passportNumber = String(number.filter { $0 != "<" })
    passportExpires = digits[3]
  }

  public func matches(_ looked: Specimen.Looked) -> (number: Bool, date: Bool) {
    switch looked {
    case .card(let number, let date): (cardNumber == number, cardDate == date)
    case .passport(let number, let expires): (passportNumber == number, passportExpires == expires)
    }
  }
}

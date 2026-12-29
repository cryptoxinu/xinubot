precondition(Failure.script(-1743) == .permission)
precondition(Failure.script(-27001) == .account)
precondition(Failure.script(-27002) == .original)
let date = NSAppleEventDescriptor.list()
precondition(deadlineText(date) == nil)
for part: Int32 in [2027, 3, 14] {
  date.insert(NSAppleEventDescriptor(int32: part), at: date.numberOfItems + 1)
}
precondition(deadlineText(date) == "2027-03-14")
print("Mail errors and Things calendar dates passed.")

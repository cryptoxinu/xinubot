---
name: receipts-into-a-list
description: Photos and files of receipts into one table.
metadata:
  xinu-when: 'turn these receipts into a spreadsheet; put the photos of my receipts in a table; add up these slips; type off these bills for me; make a list out of this pile of receipts'
  xinu-not-for: 'did I pay the bill; how much is the electricity bill; hand in an expense claim; what does an invoice term mean; how much did we spend last month'
---

# Receipts into a list

The result is a table in which each row can be traced to its picture, and sums that are right.

## 1. Read each one

Take one file at a time. A photo or a scan goes through `look`, a PDF with text through `doc.read`. From each take:

- shop, day, total, currency, tax if it is printed, how it was paid;
- the name of the file, so that the row can be checked.

Write what stands there. If the total is folded, faded or cut off, the cell stays empty and the row says "cannot be
read". An empty cell is honest. A likely number is a wrong one.

Days are easily turned round. 03/04 is the third of April or the fourth of March: go by the country of the shop, and if
that does not settle it, mark the row.

## 2. Doubles and gaps

- **Double:** the same shop and number are one purchase: the order, the invoice and its reminder are one row. Alike in
  shop, total and day only: keep both, and say once that they may be the same. Two coffees on a day are possible.
- **Gap:** pages that are numbered and not all there, a number of the invoice that is left out, a refund without its
  purchase. A refund is a row of its own, below zero.
- **Odd:** a total that is not the sum of its lines. Note both.

## 3. The table

Ask where it should go only if it is not clear. A tracker of theirs that fits is best: `tracker.list`, then
`tracker.fill`. Otherwise a file with `sheet.create`. One row for each receipt, sorted by day, one currency in a column.

When you have written into something that is there, show the first rows on a table card.

## 4. The sums

Sums come from code, never from you: `sheet.query` over the file that you made, or the sums of the tracker. One for each
currency. Give the number of receipts beside each sum, so that a missing one is noticed.

## 5. Say what is left

Three lines: how many receipts, the sum, what needs a look. List each row that could not be read by the name of its file.
Send the list when they say to whom. The pictures stay where they are unless they tell you otherwise.

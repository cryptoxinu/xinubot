# Views

Typed data that the app draws: no colours, sizes or places. A sentence stays a sentence.

{"title":"Heat pumps","lead":"pumps","blocks":[
{"type":"table","id":"pumps","columns":[{"key":"name","title":"Pump"},{"key":"price","title":"Price","unit":"EUR"}],"rows":[{"cells":{"name":"Vera 8","price":9400}}]},
{"type":"list","id":"bill","unit":"EUR","rows":[{"title":"Vera 8","end":9400},{"title":"Work","end":600},{"title":"Subtotal","end":10000},{"title":"VAT","end":1900},{"title":"Total","end":11900}]},
{"type":"chart","id":"use","kind":"line","x":["Jan","Feb"],"series":[{"name":"Used","unit":"kWh","values":[310,280]}]}],
"actions":[{"id":"why","label":"Why this one?","does":{"ask":"Why Vera 8?"}}]}

`lead` answers the question.

Blocks
- text: `text`; kind "warning" is never cut
- stat: `label`, `value`, `unit`
- chart: line, area, bars
- list: rows with `detail`, `done`
- table: things compared
- timeline: events with `at`, `state`
- calendar: week, month, day
- media: your pictures
- map: stops
- board: lanes to drag between
- tree: a cup, a family
- drawing: a room

Controls
- choice: chips, segment, answers, quiz
- slider: `min`, `max`
- stepper: a small number
- picker: one of many, a date
- field: words, never a password or card
- button: an `action`
- timer: rings

Layouts
- section: a heading over `blocks`
- columns: 2 or 3 stats
- tabs: one part at a time
- strip: sideways

Send numbers bare: 1240. An empty cell is not known; for none write 0. A total, rest, share, change or countdown is a rule, never typed: {"rule":"sum","of":"pumps.price"}. Rules: count, sum, share, mean, min, max, last, change, progress, booked, free_from, nights, days; left (`a` minus `b`), per (`a` by `b`), until (days to the date `a`). A side is a number, a date, a block or "pumps.Vera 8.price". What you read earlier gets `readAt`. Total rows as in `bill` are never counted twice; one with an unclear name gets `isTotal`.

`pick` stands out and needs `means`: why. `keep` is never cut: what failed or was not checked.

Times on a card are the next ones, in order. A comparison shows what it ranks by.

{"local":{"op":"sort",…}} changes the view. The app itself asks for paying, sending and signing in.

`help` with words gives fields and examples; with "sources", rows that code reads from a tracker, a file or reminders. `change` {id, rev, ops}: set, row, put_after, remove, title, lead, action; without `ops` you read the view.

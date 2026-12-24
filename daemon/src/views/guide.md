# Views

Typed data that the app draws: no colours, sizes or places. For numbers to compare, a plan, a choice, a thing to come back to. A sentence stays a sentence.

{"title":"Heat pumps","lead":"pumps","blocks":[
{"type":"table","id":"pumps","columns":[{"key":"name","title":"Pump"},{"key":"price","title":"Price","kind":"money","unit":"EUR"}],"rows":[{"cells":{"name":"Vera 8","price":9400}}]},
{"type":"timeline","id":"day","events":[{"at":"2027-03-12T07:10","title":"Fitter comes"}]},
{"type":"chart","id":"use","kind":"line","x":["Jan","Feb"],"series":[{"name":"Used","unit":"kWh","values":[310,280]}]}],
"actions":[{"id":"why","label":"Why this one?","does":{"ask":"Why is Vera 8 the best?"}}]}

`lead` is the block that answers the question.

Blocks
- text: `text`; kind "warning" is never cut
- stat: `label`, `value`, `unit`
- chart: line, area, bars
- list: rows with `title`, `detail`, `end`, `done`
- table: things compared
- timeline: events, with a `state`
- calendar: week, month, day
- media: your pictures
- map: stops
- board: lanes to drag between
- tree: a cup, a family
- drawing: a room, a table

Controls
- choice: chips, segment, answers, quiz
- slider: `min`, `max`
- stepper: a small number
- picker: one of many, a date
- field: words, never a password or card
- button: an `action` here
- timer: rings

Layouts
- section: a heading over `blocks`
- columns: 2 or 3 stats
- tabs: one part at a time
- strip: sideways

Send numbers bare: 1240. Every total, rest, share, change or countdown is a rule, never a number you typed; code counts it and keeps it right: {"rule":"sum","of":"pumps.price"}. Rules: count, sum, share, mean, min, max, last, change, progress, booked, free_from, nights, days; left (`a` minus `b`), per (`a` by `b`), until (days to the date `a`). A side is a number, a date, a block or "pumps.Vera 8.price". What you read at another time gets `readAt`.

`pick` stands out and needs `means`: why. `keep` is never cut: what failed or was not checked.

What a card warns of stands on its page too. Times on a card are the next ones, in order. A comparison shows the value that it ranks by.

{"local":{"op":"sort",…}} changes the view. The app itself asks for paying, sending and signing in.

`help` with words gives fields and examples. `change` {id, rev, ops}: set, row, put_after, remove, title, lead, action; without `ops` you read the view.

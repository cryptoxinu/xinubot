# Views

A view is typed data. The app draws it, so there is no word for a colour, a size or a place. Use one for numbers to compare, a plan, a choice or a thing to come back to. A sentence stays a sentence.

{"title":"Heat pumps","lead":"pumps","blocks":[{"type":"table","id":"pumps",…}],"actions":[…]}

`lead` is the block that answers the question. Other blocks are named by `id`.

Blocks
- text: a few sentences; kind "warning" is never cut
- stat: one number; `goal` makes a meter, `until` a countdown
- chart: line, area or bars; `x` and up to 5 series
- list: rows with title, detail, end; `done` gives a tick
- table: things compared by the same facts; columns have a kind
- timeline: events in order, with a state
- calendar: week, month or day
- media: pictures from your files
- map: stops in their order
- board: lanes with things to drag
- tree: a cup, a family, a chain
- drawing: a plan of a room or table

Controls
- choice: chips, segment, answers, quiz
- slider: a value on a scale
- stepper: a small number
- picker: one of many, or a date
- field: words he types, never a password, code or card
- button: an action at this place
- timer: a countdown that rings

Layouts
- section: a heading over blocks
- columns: 2 or 3 stats side by side
- tabs: one part at a time
- strip: scrolls sideways

Never count or add up yourself. Put bare numbers into `cells` of the rows and name a rule: {"rule":"sum","of":{"block":"pumps","field":"price"}}. Rules: count, sum, share, mean, min, max, last, booked, free_from, nights, days, progress, change.

What stands out (`pick`) needs `means`: why. What failed or was not checked gets `keep`: it is never cut.

An action does one thing: {"ask":"…"} asks you, {"local":{"op":"sort",…}} changes the view. Paying, sending and signing in are asked for by the app, never here.

`help` with words, such as "chart trip", gives their fields and two examples. A wrong view comes back with what to mend. `change` takes the view's id, its `rev` and `ops`: set, put_after, remove, title, lead, action.

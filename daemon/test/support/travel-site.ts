import type { FixtureWeb } from './fixture-web.ts';

/** Two invented sites of travel, with what makes real ones hard: a consent wall, a calendar, menus and parts of their own. */
export const FLIGHTS = 'https://www.example.com';
export const CARS = 'https://www.example.org';

/** The search stands in a part with a tree of its own, as many a site builds it. */
const SEARCH = `<title>Flights</title><h1>Where to next?</h1>
<div role=dialog aria-label="Cookies" class=consent style="position:fixed;inset:0;background:#fff;z-index:9">
  <p>We value your privacy</p><button onclick="this.closest('.consent').remove()">Accept all</button>
  <button onclick="this.closest('.consent').remove()">Reject all</button></div>
<fare-search></fare-search>
<footer><form method=post action="/newsletter"><label>E-mail <input type=email name=mail></label><button>Subscribe</button></form></footer>
<script>
customElements.define('fare-search', class extends HTMLElement {
  connectedCallback() {
    const root = this.attachShadow({ mode: 'open' });
    const days = Array.from({ length: 28 }, (_, i) =>
      '<button type=button role=gridcell aria-label="' + (i + 1) + ' March 2027">' + (i + 1) + '</button>').join('');
    root.innerHTML = '<style>[hidden]{display:none}</style><form method=post action="/flights/results">' +
      '<label>From <input name=from></label><label>To <input name=to></label>' +
      '<input type=hidden name=day><input type=hidden name=adults value=1>' +
      '<button type=button id=when aria-haspopup=dialog>Departure</button>' +
      '<div id=calendar role=dialog aria-label=Calendar hidden><div role=grid>' + days + '</div><button type=button>Done</button></div>' +
      '<button type=button id=who aria-haspopup=menu>1 adult</button>' +
      '<div id=menu class=passengers hidden><button type=button>Add adult</button><button type=button>Done</button></div>' +
      '<button>Search flights</button></form>';
    const at = (id) => root.getElementById(id);
    const form = root.querySelector('form');
    at('when').onclick = () => { at('calendar').hidden = false; };
    at('calendar').onclick = (e) => {
      if (e.target.getAttribute('role') === 'gridcell') form.day.value = e.target.getAttribute('aria-label');
      if (e.target.textContent === 'Done') { at('calendar').hidden = true; at('when').textContent = 'Departure: ' + form.day.value; }
    };
    at('who').onclick = () => { at('menu').hidden = false; };
    at('menu').onclick = (e) => {
      if (e.target.textContent === 'Add adult') form.adults.value = Number(form.adults.value) + 1;
      if (e.target.textContent === 'Done') { at('menu').hidden = true; at('who').textContent = form.adults.value + ' adults'; }
    };
  }
});
</script>`;

const FOUND = `<title>Flights to Rome</title><h1>Flights from Zurich to Rome</h1><p>Prices include taxes.</p>
<label><input type=checkbox id=direct onchange="document.querySelectorAll('.stops').forEach((e) => { e.hidden = this.checked })">Non-stop only</label>
<label>Sort by <select name=sort><option>Best<option>Cheapest</select></label>
<ul><li>Example Air, non-stop, 142 CHF <form method=post action="/flights/fare"><input type=hidden name=id value=1><button aria-label="Select flight 1">Select</button></form></li>
<li class=stops>Example Jet, 1 stop, 118 CHF <form method=post action="/flights/fare"><input type=hidden name=id value=2><button aria-label="Select flight 2">Select</button></form></li></ul>
<ul id=more></ul><button type=button onclick="document.getElementById('more').innerHTML = '<li>Example Wings, non-stop, 131 CHF</li>'">Show more results</button>`;

const FARE = `<title>Your fare</title><h1>Zurich to Rome, 14 March</h1><p>Free cancellation. No payment needed.</p>
<form method=post action="/flights/book"><input type=hidden name=id value=1><button>Book</button></form>`;

const RENTALS = `<title>Rental cars</title><h1>Rental cars</h1><form method=post action="/cars/results">
<label>Pick-up city <input name=city></label><label>Company code <input name=code></label>
<button type=button onclick="this.textContent = 'Code applied'">Apply code</button><button>Search</button></form>`;

export function travelSites(web: FixtureWeb): void {
  web.set('www.example.com/', { body: SEARCH });
  web.set('www.example.com/flights/results', { body: FOUND });
  web.set('www.example.com/flights/fare', { body: FARE });
  web.set('www.example.com/flights/book', { body: '<title>Held</title><h1>Your seats are held</h1>' });
  web.set('www.example.org/', { body: RENTALS });
  web.set('www.example.org/cars/results', {
    body: '<title>Cars in Rome</title><h1>Cars in Rome</h1><ul><li>Small car, 31 EUR a day with your code</li><li>Van, 74 EUR a day</li></ul>',
  });
}

# E16: the view, measured on real Chrome

Pages of our own, a small server that shows one tab of Chrome over a socket, and viewers that read a mark out of each
picture. Nothing of any account or any real page is opened. The result is `docs/plan/spike-results/E16.md`.

- `node src/lab.ts all` runs everything that needs no person (`SECONDS_EACH=5` for a quick try). Needs Google Chrome.
- `src/owner-part.sh` is the part with the owner's phone. It says each step and leaves nothing behind.
- `ios/Viewer.swift` shows the pictures in a simulator; `src/simulator.sh` builds and starts it.
- `src/Legible.swift` reads the pictures of question 1 with the system's text recognition.

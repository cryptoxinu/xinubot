# A model on your own Mac

For the owner. A model that runs on the Mac of Xinu Bot can have your private talks, and it is the only kind that a space
set to "This Mac only" uses. For that it has to listen in a place where nobody else can answer for it. The rule behind
this page is R-273 in `docs/plan/08-rulings.md`.

## Socket or port

| How the server listens | What it gets |
|---|---|
| At a **socket**: a file in a folder that only Xinu Bot's user can open | What you allow in its entry, private talks too |
| On a **port**, such as `http://127.0.0.1:11434` | Public data only, whatever you sign |

Every user on the Mac can reach a port. While your server is down, somebody else's program can take its place there, and
Xinu Bot could not tell the two apart. A file in a closed folder cannot be taken over like that.

- `llama-server` of llama.cpp listens at a socket when the value of `--host` ends in `.sock`.
- vLLM listens at a socket with `--uds` and a path.
- **Ollama and LM Studio** are set up with an address and a port. As long as yours can listen on a port only, it stays at
  public data. The models that you use with them can run in one of the servers above.

## The steps

1. Sign in as Xinu Bot's user. The server has to run as this user, not as you.
2. Make a folder that only this user can open: `mkdir -m 700 ~/models`.
3. Start the server at a socket in it: `llama-server -m <your model file> --host ~/models/talk.sock`.
4. In the settings of the provider, give the whole path of the socket in the place of an address, with the format
   "compatible" and no key. Xinu Bot asks for `/v1/chat/completions` and `/v1/models` there.
5. Sign its entry for each space. The sheet shows the path, and your consent holds for this path alone.
6. Enter its price as 0. A model without a price is not used.

## What is checked, at every connection

The socket and its folder belong to Xinu Bot's user, nobody else can open the folder, no part of the path is a link, and
no other user can change a folder on the way. If one of these is not so, nothing is sent, the next model of your order
answers where you allowed one, and Settings, Health says what is wrong and in which folder. When you start the server
again it makes a new socket at the same path, and you need not sign again.

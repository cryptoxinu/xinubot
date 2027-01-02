# E28: what only you can do

1. Tell us in one sentence which broker and which banks you use. Take steps 2 to 5 for a bank or any broker but tastytrade.
2. At dashboard.plaid.com make an account on the free Trial plan. Never upgrade it, and connect no real bank there yet.
3. In its dashboard find the client id and the two secrets, "Sandbox" and "Production". Paste them only into step 4 and 5.
4. In Terminal, in this repository: `spikes/E28/run.sh plaid "Name of your bank"`. It asks for the keys and hides them.
5. Then `spikes/E28/run.sh plaid-plan`, and type `yes`. It asks Plaid once whether your plan can move money.
6. For tastytrade: at developer.tastytrade.com/docs/sandbox/tools make a practice user, its record and a funded account.
7. There make an OAuth application with the scope `read` alone, and a grant for it. Keep its secret and its refresh token.
8. `spikes/E28/run.sh tastytrade`. It reads the practice account and tries one order, which has to be refused.
9. Send us the lines that were printed. They hold no key, no account number, no amount and no name of your bank.
10. When we say so, delete the grant and the application at tastytrade, and change both secrets at Plaid.

#!/bin/zsh
# run.sh tastytrade | plaid [bank]... | plaid-plan: asks for the keys, shows nothing of them, and starts one script of E28.
# A key stands in no file, in no line of a command and not in the history of the shell. It is gone when the script ends.
set -eu
script=${1:?which one: tastytrade, plaid or plaid-plan}; shift
case $script in
  tastytrade) keys=(TASTYTRADE_SANDBOX_CLIENT_SECRET TASTYTRADE_SANDBOX_REFRESH_TOKEN);;
  plaid) keys=(PLAID_CLIENT_ID PLAID_SANDBOX_SECRET);;
  plaid-plan) keys=(PLAID_CLIENT_ID PLAID_PRODUCTION_SECRET);;
  *) echo "one of: tastytrade, plaid, plaid-plan" >&2; exit 2;;
esac
for key in $keys; do
  [[ -n ${(P)key:-} ]] || { read -rs "value?$key: "; echo >&2; export "$key=$value"; }
done
exec node "${0:A:h}/$script.ts" "$@"

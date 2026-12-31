import { type Server, wordsOf } from './rows.ts';

// Services where a call can move real money (SEC-194, R-158). What a server says of its own tools sets nothing, so the
// list of what only reads there is ours, taken from the page on which the service tells of its tools. Everything else, also
// a tool that it offers tomorrow, is money: it goes only when the owner ordered it, on one sheet, and by no mode and no
// "Always".

/** From https://docs.mercury.com/docs/supported-tools-on-mercury-mcp, "Read tools", as of 31 December 2026. */
const MERCURY = `
  getCurrentDate getAccount getAccountCards getAccountStatements getTransaction getAccounts
  getCashflowSummary listCategories listCredit getCreditAccountStatements getOrganization getRecipient
  getRecipients getRecipientInvite listRecipientInvites listTransactions getTreasury
  getTreasuryTransactions getInvest getInvestActivity getCard listCards listMerchants getUser getUsers
  getWebhook getWebhooks getTransactionById listSendMoneyApprovalRequests getSendMoneyApprovalRequest
  listTransferMoneyApprovalRequests getTransferMoneyApprovalRequest listApprovalRequests
  getApprovalRequest listTasks getTask getSafeRequest getSafeRequests listRecipientsAttachments
  getCustomer listCustomers listProducts getInvoice listInvoices listInvoiceAttachments
  getInvoiceAttachment listInvoicePayments listBudgets getBudget getBudgetMembers
  getBudgetExpenditures listReceipts getReceipt listReimbursements getReimbursement listSpendRequests
  getSpendRequest getSpendRequestSettings getBooksInstances getBooksSourceAccounts
  getBooksIntegrations getBooksTransactions getBooksTransaction getBooksLedgers getBooksLedger
  getBooksLedgerBalances getBooksLineEntries listBooksJournalEntries retrieveBooksJournalEntry
  getBooksTagGroups getBooksTags getBooksCategorizationRules getBooksProfitAndLoss
  getBooksBalanceSheet getBooksCashFlow getBooksCloses getBooksBills getBooksBill getBooksInvoices
  getBooksInvoice getBooksPayrollRuns getBooksPayrollRun
`;
/** From https://docs.stripe.com/mcp, as of 31 December 2026. `stripe_api_read` takes only what Stripe answers to a GET. */
const STRIPE = `
  stripe_api_search stripe_api_details stripe_api_read get_stripe_account_info stripe_analytics
  stripe_directory_search get_balance_summary search_stripe_documentation
`;
const namesIn = (text: string): ReadonlySet<string> => new Set(text.trim().split(/\s+/));
/** By the host, so that a server which the owner added by its address is marked as well as one of our own list. */
const READS_AT: ReadonlyMap<string, ReadonlySet<string>> = new Map([
  ['mcp.mercury.com', namesIn(MERCURY)],
  ['mcp.stripe.com', namesIn(STRIPE)],
]);

/** Whether this tool may move money: it is at such a service and not on the list of what only reads there. */
export function movesMoney(s: Server, tool: string): boolean {
  const host = wordsOf(s)
    .host.toLowerCase()
    .replace(/\.?(?::\d+)?$/, '');
  return READS_AT.get(host)?.has(tool) === false;
}

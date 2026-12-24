# Real files

Three small public files as their makers publish them, byte for byte, taken on 2026-12-24. All other fixtures are made
by code from invented data.

| File | What it is | Source | Licence |
|---|---|---|---|
| `fdic-failed-banks.csv` | The list of failed banks: days such as `13-Oct-00`, names in Windows-1252 | Federal Deposit Insurance Corporation, `https://www.fdic.gov/bank-failures/download-data.csv` | Work of the government of the United States, in the public domain (17 U.S.C. § 105) |
| `treasury-receipts-2024-09.csv` | Monthly Treasury Statement, table 4: totals at five levels, `null` in empty cells, `'-` before a minus | Department of the Treasury, Bureau of the Fiscal Service, `https://fiscaldata.treasury.gov`, endpoint `v1/accounting/mts/mts_table_4`, `record_date` 2024-09-30, six fields, ordered by `src_line_nbr` | As above; "offered free, without restriction, and available to copy, adapt, redistribute, or otherwise use for non-commercial or commercial purposes" |
| `treasury-summary-2024-09.csv` | The same, table 9: receipts and outlays, each with its total | As above, endpoint `mts_table_9` | As above |

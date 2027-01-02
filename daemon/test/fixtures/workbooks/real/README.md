# Real files

Small public files as their makers publish them, taken on 2026-12-24: three byte for byte, and lines of a fourth. All other fixtures are made
by code from invented data.

| File | What it is | Source | Licence |
|---|---|---|---|
| `fdic-failed-banks.csv` | The list of failed banks: days such as `13-Oct-00`, names in Windows-1252 | Federal Deposit Insurance Corporation, `https://www.fdic.gov/bank-failures/download-data.csv` | Work of the government of the United States, in the public domain (17 U.S.C. § 105) |
| `treasury-receipts-2024-09.csv` | Monthly Treasury Statement, table 4: totals at five levels, `null` in empty cells, `'-` before a minus | Department of the Treasury, Bureau of the Fiscal Service, `https://fiscaldata.treasury.gov`, endpoint `v1/accounting/mts/mts_table_4`, `record_date` 2024-09-30, six fields, ordered by `src_line_nbr` | As above; "offered free, without restriction, and available to copy, adapt, redistribute, or otherwise use for non-commercial or commercial purposes" |
| `treasury-summary-2024-09.csv` | The same, table 9: receipts and outlays, each with its total | As above, endpoint `mts_table_9` | As above |
| `nz-enterprise-survey-2021.csv` | 199 of the 41,715 lines of the Annual enterprise survey 2021 (provisional), each byte for byte: `Total income` at `Level 1` in nine years and at `Level 3` in 2021. `All industries` was rounded by itself, so it is up to 2 off the sum of its parts | Stats NZ, `https://www.stats.govt.nz/large-datasets/csv-files-for-download/` | Creative Commons Attribution 4.0 International, `https://creativecommons.org/licenses/by/4.0/`. Lines were left out, none was changed |

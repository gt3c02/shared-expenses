# Shared Expenses sheet schema

The app stores everything in one Google spreadsheet named `Shared Expenses`. Another tool may append rows with the Sheets API. Follow this document exactly.

Person **A** and person **B** are stable keys. Display names live in Settings (`name_a`, `name_b`). Do not rename the keys to people's names.

- Row 1 of every tab is the header. Do not rewrite it.
- Data starts on row 2. Append new rows. Do not insert above the header.
- Write dates as `YYYY-MM-DD`. The app also accepts a Sheets date serial or a UK `DD/MM/YYYY` value when reading.
- Write timestamps as ISO-8601 UTC, for example `2026-12-05T12:00:00.000Z`.
- Write booleans as the strings `TRUE` or `FALSE`.
- Write amounts as numbers. Money is rounded to pennies (2 decimal places) in base currency.
- Soft-delete expenses and settlements by setting `deleted` to `TRUE`. Do not remove the row. A soft-deleted row still reserves its id and its `source_ref`.
- Use `valueInputOption=RAW` so dates and `TRUE`/`FALSE` stay as you wrote them.
- `id` is a UUID and must be unique inside its tab.

Machine-readable header lines (the app tests these):

HEADER expenses: id, date, description, merchant, amount, currency, fx_rate_to_base, amount_base, category, tags, type, owner, paid_by, split_mode, share_a, share_b, account, source, source_ref, recurring_id, notes, created_by, created_at, updated_at, deleted

HEADER settlements: id, date, from, to, amount, currency, amount_base, note, created_by, created_at, deleted

HEADER recurring: id, description, amount, currency, category, tags, type, owner, paid_by, split_mode, share_a_pct, frequency, day, start_date, end_date, active, last_generated

HEADER budgets: id, month, category, scope, amount_base

HEADER categories: name, emoji, kind, archived

HEADER settings: key, value

HEADER pending: row_id, import_id, uploaded_by, account, date, description, amount, currency, direction, suggested_category, suggested_payer, suggested_split, confidence, ai_note, status

## Expenses

One row per expense or income item.

| Column | Meaning |
| --- | --- |
| id | UUID. |
| date | `YYYY-MM-DD`. |
| description | Short label. |
| merchant | Shop or payee. May be blank. |
| amount | Amount in `currency`. May be negative for a refund. |
| currency | ISO code, for example `GBP`, `EUR`, `USD`. |
| fx_rate_to_base | Multiply `amount` by this to get base currency. `1` when `currency` is the base currency. |
| amount_base | `amount * fx_rate_to_base`, rounded to pennies. |
| category | Must match a `Categories.name` value. |
| tags | Comma-separated free-form tags. Example: `weekly,kids`. |
| type | `shared` or `personal`. |
| owner | `A` or `B` for a personal row. Blank for a shared row. |
| paid_by | `A` or `B`. Who paid the merchant. |
| split_mode | `equal` or `custom`. |
| share_a | Person A's share in **base currency**, not a percent. |
| share_b | Person B's share in **base currency**. |
| account | Account the money left, for example `Nationwide`, `Chase`, `HSBC CC`, `Zilch`, `Amex`, `Cash`. |
| source | `manual`, `statement`, or `recurring`. |
| source_ref | Dedupe key. For a statement line the app writes `stmt:` plus 8 hex characters: FNV-1a of `account|YYYY-MM-DD|signedAmount|description`. Signed amount is pennies as a number with debit positive and credit negative, description is trimmed and lowercased with spaces collapsed, account is trimmed and lowercased. For a generated bill, the app writes `recurring_id:YYYY-MM-DD`. Do not append a second row with the same `source_ref`. |
| recurring_id | Id of the Recurring rule, or blank. |
| notes | Free text. |
| created_by | Display name of the person who added the row. |
| created_at | ISO-8601 UTC. |
| updated_at | ISO-8601 UTC. Newer `updated_at` wins if two writers edit the same id. |
| deleted | `TRUE` or `FALSE`. |

Equal split: the remainder penny goes to person B, and `share_a + share_b = amount_base` exactly. Personal rows store the full `amount_base` on the owner's share and `0` on the other. Personal rows do not affect the balance.

## Settlements

A payment from one person to the other, which reduces the balance.

| Column | Meaning |
| --- | --- |
| id | UUID. |
| date | `YYYY-MM-DD`. |
| from | `A` or `B`. Who paid. |
| to | `A` or `B`. The other person. |
| amount | Amount in `currency`. |
| currency | ISO code. |
| amount_base | Amount in base currency, pennies. |
| note | Optional. |
| created_by | Display name. |
| created_at | ISO-8601 UTC. |
| deleted | `TRUE` or `FALSE`. |

The balance uses `amount_base` only. A settlement `from=B` `to=A` reduces what B owes A.

## Recurring

A rule that the app turns into Expenses. Generation is idempotent: a period is the pair (`id`, period date). The app will not create a second expense for the same pair, even if the earlier one was soft-deleted.

| Column | Meaning |
| --- | --- |
| id | UUID. |
| description | Copied onto each expense. |
| amount | Amount in `currency` each period. |
| currency | ISO code. |
| category | Category name. |
| tags | Comma-separated. |
| type | `shared` or `personal`. |
| owner | `A` or `B` when personal. Blank when shared. |
| paid_by | `A` or `B`. |
| split_mode | `equal` or `custom`. |
| share_a_pct | Person A's percent (0–100) when `split_mode` is `custom`. Ignored for an equal split. |
| frequency | `weekly`, `monthly`, or `yearly`. |
| day | Weekly: `1` Monday through `7` Sunday (`0` is also Sunday). Monthly and yearly: day of the month `1`–`31`. Short months use the last day, so the 31st in February is the 28th, or the 29th in a leap year. Yearly uses the month of `start_date`. |
| start_date | First date the rule may fire. `YYYY-MM-DD`. |
| end_date | Last date, inclusive, or blank. |
| active | `TRUE` or `FALSE`. Inactive rules do not generate new rows. |
| last_generated | Latest period date the app has covered. `YYYY-MM-DD` or blank. The dedupe key is still `id` + period date, not this cell alone. |

## Budgets

| Column | Meaning |
| --- | --- |
| id | UUID. |
| month | `YYYY-MM`, or `*` for every month. A row for a specific month replaces `*` for the same category and scope. |
| category | Category name. |
| scope | `shared` (shared expenses only), `A` (personal expenses owned by A), `B` (personal expenses owned by B), or `all` (every expense in the category). |
| amount_base | Budget in base currency. |

Progress is spent ÷ budget for that month. Under 80% is green, 80% up to 100% is amber, over 100% is red.

## Categories

| Column | Meaning |
| --- | --- |
| name | Unique display name. Uniqueness ignores case: `coffee` and `Coffee` are the same category. |
| emoji | Optional emoji. Blank is allowed. |
| kind | `expense` or `income`. Income is left out of spend totals and the category donut. |
| archived | `TRUE` or `FALSE`. `TRUE` hides the category from pickers. The row stays, and expenses that already use the name stay as they are. Blank means `FALSE`. |

Categories are identified by `name`, not by an id. Renaming a category also rewrites `category` on Expenses, Budgets, and Recurring, and `suggested_category` on Pending. Archiving does not delete the row, including when expenses still use it.

Seeded expense categories: Rent/Mortgage, Bills & Utilities, Council Tax, Groceries, Eating Out, Coffee, Transport, Travel, Shopping, Health & Fitness, Entertainment, Subscriptions, Gifts, Pets, Home, Personal Care, Other.

## Settings

Two columns, one setting per row.

| key | value |
| --- | --- |
| name_a | Display name for person A. |
| name_b | Display name for person B. |
| base_currency | ISO code. Default `GBP`. Every `amount_base` is in this currency. |
| schema_version | `1` |
| accounts | Optional comma-separated statement accounts. When this key is missing, the import screen uses Nationwide, Chase, HSBC credit card, Zilch, Amex, Other. |

Extra keys may be added later. The app keeps keys it does not recognise.

## Pending

Rows waiting for an external assistant to classify a statement line, then for a person to confirm them. The statement file itself is never stored.

Columns, in order. A is `row_id` and O is `status`.

| Column | Letter | Meaning |
| --- | --- | --- |
| row_id | A | Unique id, `import_id` + `-` + the line index in that import. |
| import_id | B | Random id shared by every line from one upload. |
| uploaded_by | C | Display name of the person who imported the statement. |
| account | D | Account name chosen for the file. |
| date | E | `YYYY-MM-DD`. |
| description | F | Statement narrative. |
| amount | G | Positive number. Sign is not stored here. |
| currency | H | ISO code, usually `GBP`. |
| direction | I | `debit` (money out) or `credit` (money in). |
| suggested_category | J | Filled by the assistant. Blank while `status` is `new`. |
| suggested_payer | K | Display name of who paid. Blank while `new`. |
| suggested_split | L | `50/50`, `personal`, or `skip`. Blank while `new`. |
| confidence | M | `high`, `low`, or `unknown`. Blank while `new`. |
| ai_note | N | Short note from the assistant. Blank while `new`. |
| status | O | `new` when appended, then `classified` or `error`. |

The app appends one row per extracted line and leaves J through N blank, with `status` `new`. It does not update columns J through O while `status` is `new`, so it does not race the assistant. The assistant writes J through N and sets `status` to `classified` or `error`.

Confirm appends an Expenses row (`source` `statement`, `source_ref` as above) and deletes the Pending row. Skip deletes the Pending row and does not write an expense. An `error` row may be set back to `new` (J through N cleared) so the assistant can try again.

## Balance

Shared, non-deleted expenses only:

- If A paid, B owes A `share_b`.
- If B paid, A owes B `share_a`.
- A settlement from A to B increases what B owes A (A has paid B).
- A settlement from B to A decreases what B owes A.

Personal expenses are stored but never change this number.

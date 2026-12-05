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

HEADER categories: name, emoji, kind

HEADER settings: key, value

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
| source_ref | Dedupe key. For a statement line, use the statement's own line id. For a generated bill, the app writes `recurring_id:YYYY-MM-DD`. Do not append a second row with the same `source_ref`. |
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
| name | Unique display name. |
| emoji | A single emoji. |
| kind | `expense` or `income`. Income is left out of spend totals and the category donut. |

Seeded expense categories: Rent/Mortgage, Bills & Utilities, Council Tax, Groceries, Eating Out, Coffee, Transport, Travel, Shopping, Health & Fitness, Entertainment, Subscriptions, Gifts, Pets, Home, Personal Care, Other.

## Settings

Two columns, one setting per row.

| key | value |
| --- | --- |
| name_a | Display name for person A. |
| name_b | Display name for person B. |
| base_currency | ISO code. Default `GBP`. Every `amount_base` is in this currency. |
| schema_version | `1` |

Extra keys may be added later. The app keeps keys it does not recognise.

## Balance

Shared, non-deleted expenses only:

- If A paid, B owes A `share_b`.
- If B paid, A owes B `share_a`.
- A settlement from A to B increases what B owes A (A has paid B).
- A settlement from B to A decreases what B owes A.

Personal expenses are stored but never change this number.

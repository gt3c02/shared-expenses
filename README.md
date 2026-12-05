# Shared Expenses

A mobile-first spending book for two people. It runs as a static site (no build, no server) and keeps every row in a Google Sheet you both can edit.

Use it to log shared and personal expenses, see who owes whom, settle up, track budgets, and let recurring bills post themselves. Each expense can be in its own currency. Amounts are converted into one base currency (GBP by default) and stored on the row.

## Use it

1. Follow [SETUP.md](SETUP.md) once: turn on GitHub Pages, and add your partner as a test user on the existing Google sign-in client.
2. Open the site, sign in, and tap **Create our shared sheet**. You enter both names, your partner's Gmail, and the base currency. The app makes a spreadsheet called `Shared Expenses`, shares it with them, and shows a join link.
3. Your partner opens that link, signs in, and the sheet id is remembered on their phone. The id is only stored in the browser, never in this repository.
4. Tap **+** to add an expense. The bottom bar is Expenses, Balances, Insights, and Settings.

Balances count shared expenses only, after settlements. Personal spending is listed and included in insights, but it does not change who owes whom.

On each visit the app adds any recurring bills that are due. A bill for a given period is only added once. Budgets turn green, amber, or red as the month fills up. Insights has a category donut and the last twelve months.

Pull down, or tap refresh, to sync. The last copy of the sheet stays on the phone so the list opens quickly, including offline. If a rate or a save cannot reach the network, you can type the rate, and the edit waits on the phone until you are online.

Add the site to your iPhone home screen from Safari (Share → Add to Home Screen). It installs with its own icon. Dark mode follows the phone.

Export the filtered expense list as CSV from the filters on the Expenses tab.

**Import statement** on the Expenses screen reads a CSV, PDF, or photo (including an iPhone HEIC screenshot) in the browser. The file is not saved. You check the extracted lines, then the app appends them to the Pending tab for an external assistant to classify. Come back to **Pending review** to confirm, edit, or skip each line. High-confidence lines can be confirmed together. Confirm writes a normal expense and removes the pending row.

The sheet layout is specified in [SCHEMA.md](SCHEMA.md) so another tool can append rows with the Sheets API.

## Sign-in

The page uses Google Identity Services. The OAuth client id below is public (it is not a secret). Access tokens stay in this browser's localStorage.

`941128245277-h2mc6ae7cpe0ese9s7j3cgpsgmnt996b.apps.googleusercontent.com`

A session is reused while more than about two minutes remain. After it expires, tap **Continue as** your account. A few minutes before expiry the page shows **Session ending, tap to stay signed in**. Signing out revokes the token and clears the sheet id from this phone.

## Tests

```bash
node --test tests/*.test.mjs
```

Pure calculations live in `core.js` (splits, balances, recurring bills, budgets, exchange rates, CSV, and the sheet mapping). `tests/secrets.test.mjs` fails the build if a sheet id, token, or email address is committed. The public client id above is the only allowed identifier.

When you change `index.html`, `app.js`, `core.js`, or `styles.css`, bump the `CACHE` version at the top of `sw.js` so installed phones pick up the new shell.

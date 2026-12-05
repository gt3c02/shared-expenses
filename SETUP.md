# Set up Shared Expenses

You only do this once. The sign-in client is already in the page, and its JavaScript origin is already allowed.

## 1. Turn on GitHub Pages

In this repository, open **Settings → Pages**. Under **Build and deployment**, choose **Deploy from a branch**. Set the branch to **main** and the folder to **/ (root)**, then save.

After a minute or two the site is at **https://gt3c02.github.io/shared-expenses/**.

## 2. Let your partner sign in

In Google Cloud, open the existing OAuth client (the one already used by the food diary).

- Under **Google Auth Platform → Audience → Test users**, add your partner's Gmail. While the app is in Testing, only those addresses can sign in.
- If they are not already on, enable the **Google Sheets API** and the **Google Drive API** (APIs & Services → Library).

You do not create a new client, and you do not put a key or a sheet id in the repository.

## 3. Create the sheet and send the link

1. Open https://gt3c02.github.io/shared-expenses/ and sign in with Google. If Google says the app is not verified, that is expected for a personal app in Testing: continue, and allow Sheets and Drive access.
2. Enter both names, your partner's Gmail, and the base currency (GBP is already selected). Tap **Create our shared sheet**.
3. Copy or share the join link. Your partner opens it on their phone, signs in, and you are both on the same sheet.

On an iPhone, open the page in Safari and use **Share → Add to Home Screen**. Sign in once inside that home-screen icon as well. It keeps its own storage, separate from Safari.

You stay signed in for about an hour. The page will ask for one tap to continue. It will not open a Google window unless you tap.

# Privacy Policy — BRINGAS MANAJEMENT

**Effective date:** 6 December 2026
**App:** BRINGAS MANAJEMENT — Reader Desktop v1 (read-only YouTube channel reader)
**Developer:** HYDRA TEAM BRINGAS
**Contact:** ilyasalmaki2025@gmail.com

## What this app does

BRINGAS MANAJEMENT is a desktop application that reads public and
account-owned data from YouTube channels you own or manage, and displays it
in a single dashboard: channel name, number of uploaded videos, last public
video time, number of drafts (private + unlisted), subscriber count, watch
hours (28 days and 12 months), and an estimated monetization signal. The app
is read-only: it never uploads, edits, deletes, or publishes anything.

## Data the app accesses

When you connect a channel, the app uses the Google account you sign in with
and the YouTube Data API v3 and YouTube Analytics API to read:

- Channel metadata (name, channel ID, subscriber count)
- Video lists (titles, publish times, privacy status: public, unlisted, private)
- Watch-time statistics (28 days and 12 months)

No other Google data is accessed. The app does not read your emails,
contacts, files, or any other Google service.

## How your data is stored

- Your Google OAuth access token and refresh token are stored **only on your
  own computer**, encrypted (Electron `safeStorage` where available, with an
  AES-256-GCM encrypted file fallback). Tokens are never sent to the
  developer or to any third-party server.
- Channel data fetched from YouTube is kept in a local database on your
  computer and displayed only inside the app.
- Your Google Client ID and Client Secret (which you enter in the app's
  Settings) are stored locally on your computer only.

## Data the app does NOT collect or share

- The app sends **no data** to the developer or to any third party, other
  than the API requests to Google described above that are necessary for the
  app to function.
- The app contains no advertising, no analytics, no tracking pixels, and no
  fingerprinting.
- The app does not sell, rent, or share your data with anyone.

## Third-party services

The app communicates with Google services (YouTube Data API v3 and YouTube
Analytics API) using your own Google Cloud project credentials. Use of those
services is governed by Google's Privacy Policy
(https://policies.google.com/privacy) and the YouTube Terms of Service
(https://www.youtube.com/t/terms).

## Data retention and deletion

- Tokens and channel data remain on your computer until you remove a channel
  from the app or uninstall the app.
- To revoke the app's access to your Google account at any time, go to
  https://myaccount.google.com/permissions and remove "Bringas Manajement".
  The app's locally stored tokens for that account stop working immediately.
- Uninstalling the app removes its local data from your computer.

## Changes to this policy

If this policy changes, the updated version will be published at this same
location with a new effective date.

## Contact

Questions about this policy: ilyasalmaki2025@gmail.com

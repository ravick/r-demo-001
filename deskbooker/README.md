# Desk Booker

Book a hot desk for a day. One desk per person per day, up to 14 days ahead (today through today+14, inclusive).

Run: `npm start` (port from `PORT`, default 3001). Test: `npm test`. No dependencies.

## Settings
- `BLACKTOPS_APP_DATA_DIR`: where `deskbooker.json` lives (default `./.data`).
- `APP_TIMEZONE`: the office time zone that decides "today" (default `UTC`).
- `APP_SETUP_CODE_HASH`: hash of the requester's setup code (set in `.blacktops/apps.yaml`).
- `APP_SETUP_GENERATION`: raised by Blacktops after a setup-code reset; reopens `/setup` once.

## First admin and invites
The first admin is made only on `/setup`, with the requester's setup code. The first visitor never becomes admin.
Admins invite everyone else on `/admin/invites`; the link is shown once and works once, for 7 days.

## Removing a desk
A removed desk takes no new bookings. Existing bookings stay (and can be cancelled) until their day passes; then the desk is dropped.

## Example sign-ins (local testing only)
Run `/setup` with a setup code whose hash you set yourself, for example
`APP_SETUP_CODE_HASH=$(node -e "console.log('sha256:'+require('crypto').createHash('sha256').update('example-setup-code-138r').digest('base64url'))") npm start`,
then use the code `example-setup-code-138r`, the email `admin@example.test` and a password you choose.

## Feedback
Every page includes the Blacktops feedback widget; `GET /api/blacktops/identify` tells it who is signed in
(set `BLACKTOPS_WIDGET_SECRET` for verified identity). There is no feedback form of its own.

## Screenshots
`docs/screenshots/` shows the date view and the admin page at 390 px and 1280 px, signed in as an admin:
- `date-view-empty-*` and `admin-empty-*`: the empty state before any desk exists.
- `date-view-error-*`: the error for a date outside the booking window (`/?date=2020-01-01`).
- `admin-error-*`: the error for adding a desk whose name already exists.
- `date-view-*`: the date view with one free desk.

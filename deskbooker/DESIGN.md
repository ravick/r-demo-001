# Design

## Direction
A small office team needs to see free desks and book one fast. Calm and plain: soft indigo tint, one confident primary, muted warm and cool accents; small line icons and one small illustration for the empty state (no brief tone was given beyond "small team test app").

## Conflicts
None.

## Tokens
- Primary indigo (actions). Accents: warm orange tint marks someone else's booking, teal tint marks free desks. Tinted surfaces: header band, chips, invite link. Neutrals: template ramp. Status: danger, success, warning from `tokens.css`.
- Type: system stack, weights 400, 500, 600. Space: 4 px base. Radius 4 / 8 / 14. Both light and dark are in `tokens.css`.

## Imagery and icons
- Icons: inline SVG line set (desk, plus, check, x, user, calendar, trash, mail) beside text.
- Pictures: a small desk illustration in the empty state; a desk mark tile per row.
- Source: inline SVG only, nothing hot-linked.
- Phone first screen: the date and the desk list with a Book button on each free row; no large header picture.

## Layout
| Screen | Phone (390 px) | Desktop (1280 px) |
|---|---|---|
| Desks (date view) | date picker, desk rows with Book/Cancel, then My bookings | desk list left, My bookings panel right |
| Manage desks | desk list with Remove, add form | list left, add form right |
| Invite people | form, link shown once, pending list | form left, pending list right |

## Components
Button (primary, secondary, quiet, danger), field, card, desk row, chip, flash message, empty state.

## States
Empty: "No desks yet" with the next step. Error and success: in-page flash messages. Out-of-window dates show a message and no Book buttons.

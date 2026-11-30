# Bugs

Problems seen while using the product, logged to fix later instead of
interrupting the current thread. This file is for things a person sees
behave wrong; code debt goes in `REPAIR-QUEUE.md`, features in
`ROADMAP.md`. A bug whose cause is a queue row names it in Notes; the fix
removes the row.

## How to use

- **`/bug <what you saw>`** adds a line to the Inbox without fixing it.
  Typing a line straight into the Inbox works too.
- **`/bugs`** turns Inbox lines into numbered entries under Open and lists
  what's open, asking only what can't be worked out from the code.
- **`/fix B-012`** fixes that bug; `/fix` alone takes the top of Open. The
  entry moves to Fixed with the date and a line on the cause, and the
  commit message ends with the number (`Checkout: … (B-012)`).

Priority: **P1** blocks the main thing people come to do · **P2** wrong
but there's a way round it · **P3** cosmetic or rare. Reword these for
this product; `/bugs` reads them from here.

## Inbox

<!-- One line each. Surface, what you saw, how to get it again if you know. -->

## Open

<!--
### B-NNN · Short title
- **Priority:** P2
- **Surface:** the app, screen, or URL
- **Logged:** YYYY-MM-DD
- **Seen:** what happened
- **Expected:** what should have happened
- **Steps:** how to get it again, if known
- **Notes:** screenshots, suspected file, the queue row or question it waits on
-->

## Fixed

<!-- Newest first.
### B-NNN · Short title
- **Fixed:** YYYY-MM-DD
- **Cause:** one line
-->

# /bug

Log a bug for later without fixing it. The bug is whatever I wrote after
`/bug`.

1. Append it as one line to the Inbox in `docs/BUGS.md`, in my words. Put
   the surface first if I named one or it's obvious from this chat
   (`Checkout: total overlaps the button at 375 wide`). If the file doesn't
   exist, run `npx harness adopt docs/BUGS.md` first.
2. Don't investigate, fix, number or triage it, and don't touch any other
   file. If I wrote nothing after `/bug`, ask what to log.
3. Say "Logged." in one line, then carry on with whatever we were doing.
   Don't commit it on its own; it goes in with this chat's next commit.

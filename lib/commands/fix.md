# /fix

Fix one bug from `docs/BUGS.md`. If I wrote a number after `/fix`
(`/fix B-012`), take that one; otherwise take the top of Open (highest
priority, then lowest number). If the Inbox has lines, triage them first as
`/bugs` does, so the pick is from the full list.

1. Run `git status`. If the tree has changes this chat didn't make, stop
   and tell me: the fix should be the only thing in its commit.
2. If the project keeps a spec for the surface (a contract, a design doc),
   read it before changing what the surface does. Reproduce the bug, or
   find the cause in the code, before editing. If you can't do either, say
   what you tried and stop.
3. Tell me the cause in a sentence or two. Ask before fixing if the fix
   changes behaviour I'd have taste about (layout, copy, flow), or touches
   anything the working agreement says to ask about (auth, schema, a new
   dependency, a third party, an environment variable). Otherwise go ahead.
4. Make the smallest fix. Anything else you notice goes where the findings
   rule says, not into this diff. If the project's rules name a check to
   run after a change to a flow, run it.
5. Move the entry to the top of Fixed, cut down to its title, today's date
   and a one-line Cause. If the fix changed what the surface does, update
   its spec too. If the entry's Notes name a `docs/REPAIR-QUEUE.md` row
   this fix resolves, remove the row.
6. `npx harness turn` clean, then commit the fix and `docs/BUGS.md`
   together, by name, in this repo's commit style with the number on the
   end (`Checkout: total no longer overlaps the button (B-012)`).
7. Tell me what was wrong, what changed, and how to see it fixed. Don't
   start the next bug unless I ask.

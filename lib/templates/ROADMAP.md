# Roadmap

A living map of where we are and what comes next. Not a plan to defend:
reorder it when the work says so, and note why under **Changes**. Each
item's detail lives where it's built (a spec, `CONTEXT.md`, the code);
this file only says order and status.

Bugs are in `BUGS.md` and code debt in `REPAIR-QUEUE.md`. This file holds
what neither does: features not built yet, work too big for a queue row,
and decisions waiting on someone.

**Status key:** ✅ done · ▶ in progress · ◻ next · ⏸ waiting on a decision

**Last updated:** YYYY-MM-DD

## Where we are

What is true today, one bullet per area. Edit a bullet when it stops being
true; don't add history to it.

## Next

In order. Take a line off when it's done; add what it unblocked.

1.

## Steps

<!--
### 1. Step name ◻

| | Item | Where |
|---|---|---|
| ◻ | what, in one line | where its detail lives |
-->

## Alongside, any time

These don't block the steps and fit between them.

| | Item | Where |
|---|---|---|

## Waiting on you

Decisions and outside work that hold something above, or a P1 in
`BUGS.md`. Remove a line when it's answered, and move the answer to where
the work is.

## Done

| Step | Finished | Where the detail is |
|---|---|---|

## Changes

Only when the order or a target moves, and why. Newest first.

## Updating this file

This file is read at the start of many chats, so its size is a cost every
chat pays. Keep it to order and status.

- **A row is one line**: what, and where its detail lives. History, dates
  of sub-steps and what was tried go in the spec, the commit or the PR.
- **"Where we are" is edited, not appended.** Change the bullet for the
  area a change touched, and only if what's true changed.
- **"Next" stays a short ordered list.**
- When every row of a step is done, move it to Done as one line.
- Add to **Changes** only if the order or a target moved.
- Bump **Last updated**.

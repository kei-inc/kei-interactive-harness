# /bugs

Triage the Inbox in `docs/BUGS.md` and show me what's open.

1. Run `git status`. If `docs/BUGS.md` or `docs/REPAIR-QUEUE.md` has
   changes this chat didn't make, another chat may be mid-edit; tell me
   before writing to it.
2. Check `docs/REPAIR-QUEUE.md` for rows added since the last
   `Bugs: triage` commit. A row describing something a person would see
   behave wrong (a screen, copy, a state, a wrong answer) belongs in the
   bug list: move it to the Inbox, keeping its date and suspected file,
   and remove it from the queue. Code debt, scale, tooling and refactors
   stay where they are.
3. Turn each Inbox line into an Open entry using the template in the file,
   with the next `B-NNN` number (one past the highest in Open or Fixed;
   never reuse one). Fill Surface, Seen and Expected from what I wrote.
   Look in the code just far enough to put a suspected file under Notes;
   don't start fixing. If a line duplicates an Open entry, fold it in. If
   the cause is a row still in the repair queue, name the row in Notes.
4. Sort what isn't a bug by the findings rule: a feature not built goes to
   `docs/ROADMAP.md`, a question only I can answer to its open questions,
   and the bug that waits on it names it in Notes rather than carrying it
   in Expected.
5. Set the priority yourself when it's clear, using the definitions in
   `docs/BUGS.md`. Ask me only about the ones you can't tell, all together
   in one question.
6. Keep Open sorted by priority, then by number. Empty the Inbox.
7. Commit only the files this triage touched (`docs/BUGS.md`, and
   `docs/REPAIR-QUEUE.md` or `docs/ROADMAP.md` if anything moved), by
   name: `Bugs: triage`.
8. Show me a short list of Open: number, priority, surface, title. Point
   out any that look like the same cause, anything moved in or out, and
   which one you'd fix first.

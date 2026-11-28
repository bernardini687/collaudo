# 01: Serve the app and keep a list of boards

**What to build:** The app starts with one command and lets a user build up a list of boards that is still there after a reload. Running `./serve` in a fresh checkout serves the app on port 8080. On `/`, typing a title into the new-board input and pressing Enter adds a board to the list, in creation order. This delivers user stories 1–10, 19 and 41 of `blueprint/spec.md`. The contract for it is in that spec's sections on the start convention and routes (`/`), its testids for `/` (`new-board-title`, `board`, `board-title`), and its rules for creating, for titles and for persistence.

**Blocked by:** None (can start immediately).

- [ ] In a fresh checkout of the committed repo, `./serve` installs and builds whatever it needs, stays in the foreground, needs no environment variables, and serves the app on port 8080 on all interfaces.
- [ ] The app answers from another machine under the host's own name, the way a deployed app does.
- [ ] `/` answers within 60 seconds of `./serve` starting, install and build included.
- [ ] A new browser profile shows no boards on `/`.
- [ ] Typing a title into `new-board-title` and pressing Enter adds a `board` whose `board-title` is the trimmed title, at the end of the list.
- [ ] A blank or whitespace-only title adds nothing. Two boards may share a title.
- [ ] Boards, their titles and their order are unchanged after a reload.
- [ ] The repo has its own automated tests covering the above, and they pass.

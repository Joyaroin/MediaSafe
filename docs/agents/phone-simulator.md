# The iPhone simulator

Playwright's WebKit is not iOS Safari. What depends on how a screen moves, scrolls or takes a finger is looked at on the
simulator, by the orchestrator: one simulator, about 4 GB of memory, and no other session has its tools.

## When
1. **A fault reported from a real iPhone: before a builder starts.** Reproduce it, find the cause on the smallest page that shows
   it, and put both in the brief. If it doesn't show there, the brief says so. On #871 the browser suites and two reviews passed
   the fault, a builder named the wrong cause after an hour, and the simulator showed the real one in about 15 minutes.
2. **Just before a merge, once the review and the tests have passed:** about 5 minutes on a build of the head that merges, when
   the change can be seen or felt on a phone (a slide, scrolling, a tap or a hold, the keyboard, layout). Record it and look at
   the frames. Nothing else waits for it: not saves, server work, or docs.

## What it replaces
For how a phone screen looks or moves: a reviewer's browser check, and the WebKit tests past the one that is red first. It
replaces no test of saving, signing in, lost answers, or presses in many orders.

## How
- Never beside a browser run on the same Mac: pause it or wait for it. Nine tests went red while the simulator started.
- A local build behind a small proxy that adds a fixture session's cookie, never a real sign-in. The proxy can also put a style
  into each page, which tries a rule of CSS with no rebuild.
- Record the screen, then make a sheet of its frames with `ffmpeg` and read that.
- It runs at the Mac's speed, so it says nothing about how fast a phone is. A real iPhone has the last word on how it feels.

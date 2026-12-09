# Verify Notes setup

Use a fresh browser profile and `wt demo` in the feature worktree. Open the URL it prints. The demo isolates HOME and Ori data; use only folders under that sandbox. No native folder-picker permission or API key is required for the create or counts-only paths.

1. Hire the assistant and **Build my HQ** from the HQ card. Check its main and customized review: neither offers Notes. The result offers **Show me a project folder** and **Explore HQ**. `<Workspace Directory>/My Notes` does not exist.
2. In Personal HQ, open the unset **Notes** building. Check the two ownership lists, seed preview and four named steps. Dismiss with **Not now**. Reopen, choose **Next: where it lives**, and dismiss there too. No folder or deferral should exist. Test Escape and focus return from the Map, Overview, and the unset **My Notes** page.
3. From the building press **Next: where it lives → Set it up**. Wait for Ready, check the reported path on disk, then press **Done**. Without reloading, the building shows the connection and the completed Notes quest is under the list's done disclosure. The drawer has not opened. **Save an idea** on Ready opens a writable Inbox capture; it does not save a note by itself.
4. In a second fresh sandbox, create a small Markdown fixture with one open checkbox. Use **A folder I already have** and choose the fixture. Check the bounds, storage and model disclosure before **Read it**. With no model, expect counts only. For a live check, configure a Claude API system model and supply credentials through `with-keys`. Expect Ready to report the read, with no new, changed or touched files in the fixture.
5. On connected **My Notes**, choose **Connection settings… → Disconnect**. **Keep it connected** cancels. Confirming disconnect leaves files intact and shows a receipt with no setup button. A fresh chat has no unsolicited setup question or seven-day re-offer.

The original hire landing, connected/missing management, notebook layout and server compatibility endpoints are not changed. A stored unfinished HQ Notes step still has **Retry notes setup**. Never manufacture that state in a real profile.

Run the isolated Chromium journeys (each file gets its own disposable server):

```sh
./scripts/e2e-fresh.sh --sandbox-env NOTES_WIZARD_SANDBOX \
  tests/notes-setup-wizard.spec.ts tests/notes-setup-readonly.spec.ts \
  tests/notes-setup-failures.spec.ts tests/hq-notes-onboarding.spec.ts -- --workers=1
```

For the live read, wrap the same command in `with-keys`, run just `tests/notes-setup-readonly.spec.ts` and pass `--env NOTES_WIZARD_LIVE=1` before the spec. It asserts a model-authored headline, not just a successful HTTP response.

# Verify the Documents Manager’s first look

Use a fresh local macOS/APFS split demo profile, not your Documents folder. The repeatable, credential-free walkthrough creates synthetic files and tests the map, the saved report and Filing through Undo:

```sh
ORI_DEMO_SPLIT_PROFILE=1 ./scripts/e2e-fresh.sh \
  --sandbox-env ORI_HQ_FIRST_VISIT_SANDBOX tests/hq-documents-first-look.spec.ts
```

This checks the manual fallback. With an available assistant and folder support, the same guide opens **Add folder** instead. To test the fallback, use a profile without an available assistant model: run `ORI_DEMO_SPLIT_PROFILE=1 ORI_DEMO_NO_CODEX=1 wt demo`, create a `Documents` folder inside the **printed sandbox HOME**, then follow these steps:

1. In a fresh Personal HQ, open **Quests** and press **Show your assistant a folder**, then **Add folder** on Home. Confirm the reviewed Documents Manager, then **Open workspace**. The map shows the manager’s invitation, not a banner.
2. Open the invitation. Check the disclosure (names and structure; a configured model may receive metadata, not contents). Choose **Not now**, reload, and confirm nothing ran. **Documents Manager → Documents first look…** still opens the offer. Older links may need **Verify Documents folder** first; verification is not a start.
3. Choose **Start first look**. Review the single ready cue, close the report, leave and return. The cue stays quiet; **Documents Manager → First-look report** opens the same report without approving anything. A failed look offers its ticket instead.
4. At phone width, use the manager button above the map with Enter, even when the marker is out of sight. **Find projects…** opens the names-only folder picker. Escape returns focus without moving the map. Check the manager is also available under Overview.

An unrelated workspace has no guided manager menu. A review, search grant, Filing station build and file moves are separate decisions, not effects of visiting the map.

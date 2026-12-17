# Start a workspace empty or bring files

Run `ORI_DEMO_SPLIT_PROFILE=1 ./scripts/demo-server.sh 19861` from this branch. Use its printed URL and sandbox, not your daily Ori profile. Finish or skip first-run onboarding. You do not need a model, a Personal Assistant, a folder grant, or a team to write a note.

1. On **Home → Map**, choose **New Workspace**, type a name, and cancel. The workspace list should not change.
2. On **Home → Files**, choose **New Workspace**, enter **Album release**, and press **Create**. Album release opens without asking you to choose a blueprint, map point or teammate. Check that it has no agents or tickets. Only its managed folder under the sandbox’s Ori Workspaces directory is present.
3. Choose **Write a note**. Title it **Track list** and enter `Track list: Northbound, Side B`. Wait for **Saved**, reload the workspace, then open **Files → Notes → Track list**. The text is still there.
4. Back on Home, try **Album release** again. The name stays editable and the older workspace does not open. After an uncertain confirmation, use **Check status**: it reads the original request, not a new attempt.
5. Configure a Personal Assistant and build its HQ. In Album release, choose **Ask your assistant** and send **Help me organize incoming files here.** The offer is **Add Filing** to Album release. Choose **Not now**: it must not create a workspace, install Filing, or hire anyone.
6. In Personal HQ, open **Quests** at the top and press **Show your assistant a folder** (the panel opens by itself on a first visit). The focused **Add folder** button opens folder setup, not the name form. Cancel before committing. The guided button disappears when used or dismissed. There is no arrow beside **New Workspace**. The Files toolbar’s **Import Folder** and **Create Group**, and blueprint-specific links, keep their separate reviews.

## Optional files or folder

1. Make an `Album release` directory containing two small text files under the printed sandbox’s `home/`. Open **New Workspace → Add files or a folder → Link a folder**. The demo disables desktop launches: paste `~/Album release` and press **Use this path**. The pending link suggests **Album release** only if Name was empty. Change it to **Winter EP**. Remove the selection or cancel: no workspace, copy, or link should appear.
2. Repeat and press **Create**. Winter EP opens without hiring. The selected folder is linked read-only in place; there is no scan or setup wizard. An expired or replaced selection requires choosing the folder again; it must not silently use the new path or create a copy.
3. Repeat once more with a new name: paste the path and press **Create** without pressing **Use this path**. The folder is linked all the same; a typed path is never dropped. Then paste a path with no folder at it and press **Create**: nothing is created and the field says why. Correct the path and press **Create with manager**: the folder is linked, nothing is created, and the form says a workspace with a linked folder starts without a manager. **Create** then finishes it.
4. In another creation, choose **Copy files** and select both originals. Create, then open **Files → Stored in Ori**. Check both copies and the untouched originals. To defer the choice, create by name and use **Map → Add files or a folder** later.
5. If creation or copying loses a response, use **Check status** if offered. If some copies cannot be verified, use the result’s **Open** link and inspect Files before adding only the missing ones. A transport failure does not mean nothing was saved. Reloading never restores local file selections or replays uploads. Copying whole folders and granting write access are outside this form.

Run the real browser attachment checks (including injected lost replies) in a fresh profile:

```sh
ORI_DEMO_SPLIT_PROFILE=1 ./scripts/e2e-fresh.sh --port 19862 \
  --sandbox-env ORI_WORKSPACE_ATTACHMENTS_DEMO tests/new-workspace-attachments.spec.ts -- --workers=1
```

**Repeatable name-only browser check:** stop the manual server first, then run:

```sh
ORI_DEMO_SPLIT_PROFILE=1 ./scripts/e2e-fresh.sh --port 19861 \
  --sandbox-env ORI_NAME_WORKSPACE_DEMO tests/name-only-workspace.spec.ts -- --workers=1
```

This uses the real host without credentials. It drops a real successful confirm response, verifies exactly one confirmation and one status read, and captures desktop and phone evidence under `tasks/evidence-name-only-workspace/`. To also check with a configured Claude API model, use a fresh split-profile demo server started with `with-keys`, and run the same spec with `PLAYWRIGHT_BASE_URL` set to its URL, `ORI_NAME_WORKSPACE_DEMO` to its sandbox, and `ORI_NAME_WORKSPACE_CLAUDE=1`. The Filing offer is host-routed: it is not a test of generated model prose. Neither path tests native folder picking or migrates existing workspaces.

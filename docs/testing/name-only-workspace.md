# Create a workspace by name

Run `ORI_DEMO_SPLIT_PROFILE=1 ./scripts/demo-server.sh 19861` from this branch. Use its printed URL and sandbox, not your daily Ori profile. Finish or skip first-run onboarding. You do not need a model, a Personal Assistant, a folder grant, or a team to write a note.

1. On **Home → Map**, choose **New Workspace**, type a name, and cancel. The workspace list should not change.
2. On **Home → Files**, choose **New Workspace**, enter **Album release**, and press **Create**. Album release opens without asking you to choose a blueprint, map point or teammate. Check that it has no agents or tickets. Only its managed folder under the sandbox’s Ori Workspaces directory is present.
3. Choose **Write a note**. Title it **Track list** and enter `Track list: Northbound, Side B`. Wait for **Saved**, reload the workspace, then open **Resources → Notes → Track list**. The text is still there.
4. Back on Home, try **Album release** again. The name stays editable and the older workspace does not open. After an uncertain confirmation, use **Check status**: it reads the original request, not a new attempt.
5. Configure a Personal Assistant and build its HQ. In Album release, choose **Ask your assistant** and send **Help me organize incoming files here.** The offer is **Add Filing** to Album release. Choose **Not now**: it must not create a workspace, install Filing, or hire anyone.
6. In Personal HQ, choose **Create a workspace from Documents → Go to Home** (under **Things to try** on return visits). The focused **Add folder** button opens folder setup, not the name form. Cancel before committing. The guided button disappears when used or dismissed. The arrow beside **New Workspace** offers **Use a blueprint** and **Create Group** without putting either choice in the name form. The Files toolbar’s **Import Folder** and blueprint-specific links keep their separate reviews.

**Repeatable browser check:** stop the manual server first, then run:

```sh
ORI_DEMO_SPLIT_PROFILE=1 ./scripts/e2e-fresh.sh --port 19861 \
  --sandbox-env ORI_NAME_WORKSPACE_DEMO tests/name-only-workspace.spec.ts -- --workers=1
```

This uses the real host without credentials. It drops a real successful confirm response, verifies exactly one confirmation and one status read, and captures desktop and phone evidence under `tasks/evidence-name-only-workspace/`. To also check with a configured Claude API model, use a fresh split-profile demo server started with `with-keys`, and run the same spec with `PLAYWRIGHT_BASE_URL` set to its URL, `ORI_NAME_WORKSPACE_DEMO` to its sandbox, and `ORI_NAME_WORKSPACE_CLAUDE=1`. The Filing offer is host-routed: it is not a test of generated model prose. Neither path tests native folder picking or migrates existing workspaces.

# Filing in the current workspace

Start a disposable server: `ORI_DEMO_SPLIT_PROFILE=1 ./scripts/demo-server.sh 19747`. Use only the sandbox HOME it prints. No provider key, specialist or desktop picker is needed.

For the automated journey, run this against that **fresh** server from the same worktree (set `ORI_FILING_SANDBOX` to its printed `SANDBOX` path):

```sh
PLAYWRIGHT_BASE_URL=http://localhost:19747 npx playwright test tests/filing-in-current-workspace.spec.ts --workers=1
```

To try it by hand:

1. Set up a Personal Assistant and its HQ. Open a normal project named **Album release**, add a **Track list** note and a release ticket, and choose **Not now** if invited to hire a Commander.
2. Open the assistant drawer, addressed to the **Personal Assistant**. Send **Help me organize incoming files here.** The offer names Album release. Choose **Not now**. No workspace, install or folder connection should appear.
3. Ask again and double-click **Add Filing**. Filing opens in Album release with no folder selected. No file was scanned, moved or monitored, and nobody was hired. Return to the project, reload and ask again: choose **Continue Filing setup**, not Add.
4. Attach a disposable folder containing a settled synthetic PDF to this workspace. In Filing, review the named folder, leave monitoring unchecked, then press **Allow filing in …**. This separate approval prepares the first metadata review. Return to the workspace and repeat the original request. **Open Filing review** shows the saved file without another scan; the original note, ticket and file remain.
5. Try a project switch before confirming a fresh offer: the old action must disappear or refuse, not install anywhere. From an app-wide page with no project, the same request must not offer an install. **How should I name my files?** stays on the normal conversation path.

This is not a new Documents/Downloads station, folder hire, blueprint, workspace creator or purchase flow. Installation alone does not authorize setup or file decisions.

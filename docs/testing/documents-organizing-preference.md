# Try the Documents Manager’s organizing preference

If you already hired a Manager for your Documents folder through **Add folder**, keep that workspace. Open its saved first-look report on the workspace map. **Tell me how you organize** appears below the report, above any **and N more** control. You can also open the Manager button beside **Settings** to start or revisit the interview. Ori checks that the original Manager and folder are still the same; a folder just named Documents does not qualify.

![Existing folder-hire report with Tell me how you organize above the overflow control](documents-organizing-preference/existing-hire-report.png)

To test with synthetic files, use a fresh **split-profile** macOS demo. Do not point a smoke server at your own Documents folder. The automated journey builds this branch, creates `home/Documents/Clients/Acme` and a loose synthetic `Acme proposal.pdf` inside the sandbox, and exercises the real Manager dialog:

```sh
ORI_DEMO_SPLIT_PROFILE=1 ./scripts/e2e-fresh.sh --port 19464 \
  --sandbox-env ORI_INTERVIEW_SANDBOX tests/documents-organizing-preference.spec.ts -- --workers=1
```

For the optional model-backed interview and fresh-chat reply, wrap the same command with `with-keys` and set `ORI_INTERVIEW_MODEL=claude-haiku-4-5`. This selects the Claude API in the disposable workspace before creating the Manager. Never put a key in a fixture. The default run exercises the no-model path.

1. To try the journey by hand, run `ORI_DEMO_SPLIT_PROFILE=1 ./scripts/demo-server.sh` and create the two fixtures above in the printed sandbox’s `home/Documents`. From Personal HQ, open **Quests** and press **Show your assistant a folder**, finish guided creation, then **Open workspace**.
2. Accept **Start first look** and open its report. When Filing has files to review, expand the Manager’s map cue. **Review files** stays first; **Tell me how you organize** sits directly beneath it, not behind **and N more**. Select it to open the first question. With no other work, the invitation is the cue itself. The Manager header also offers the conversation. Expect a question about `Clients`, not a proposed move. **I don’t have a system yet** asks how you find documents instead.
3. Choose **Not now**, reload, and check that there is no repeat invitation or new preference. Reopen from the Manager. Answer “Finished work only; active proposals stay loose.” **Reply to Manager** sends the indicated folder name and answers, not files. Without a supported model, **Review wording** uses your own words. Edit the draft, then **Save**. Closing before Save must leave Memory unchanged.
4. In a new workspace Manager chat, ask “Where does Acme proposal.pdf belong?” Expect the Manager to ask whether it is finished, not to decide from the filename. Check that the PDF is still loose.
5. Open the editor again, then correct its feedback entry in **workspace Memory** in another tab. The stale editor must not overwrite the correction. Reopen to see the corrected wording. Remove the entry in Memory and start a fresh chat: no standing rule remains. A different workspace should never acquire the rule.

![Expanded Manager balloon: 13 files to review, Review files, then Tell me how you organize](documents-organizing-preference/organize-beside-filing.png)

The first look itself needs separate approval. The interview does not scan again, read document contents, change Filing destinations, start monitoring, or move any files. No Filing station is needed.

# Verify the hand-over after hiring a personal assistant

1. From the feature branch, start a **fresh disposable** Ori profile with `with-keys ./scripts/demo-server.sh 8931` (choose a free port). Open the printed URL, finish onboarding, and confirm the sandbox's default workspace directory. The hire needs an available model; no plugin, folder access, or model-generated answer is needed.
2. On **Agents → New Agent**, name the personal assistant, choose a Claude API model, and press **Hire** and the name. Expect plain Home with the Map visible and the drawer closed. The assistant's button should say **Has a plan for your HQ** and have a dot named **Unread HQ plan**.
3. Reload, then visit Agents or Settings without opening the drawer. The dot and line should still be there. Check at 320px in both themes: the line should be readable without scrolling sideways.
4. Press the assistant's button. On Home, the open drawer should show **✓ Meet your assistant**, **A home base for _name_**, **Build my HQ**, **Customize setup**, and **Not now**. Opening it should not build anything.
5. Close and reload. The line should stay; the dot should not return. Open again and choose **Build my HQ**: the line should disappear during the build and stay gone once HQ exists.
6. With work waiting, follow an **N need you** link from another page. It should still open Today's strip. A workspace Commander's real unread message should retain its message label and action, not act as an HQ invitation.

The HQ card's content, Map walkthrough, and what the build creates are unchanged.

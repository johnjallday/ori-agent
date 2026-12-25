# Ori in Chrome

Open My Places from Google Maps, or review a single place in Ori before saving. This optional developer preview works in a regular Chrome 123+ window with a local Ori build that includes the Saved connection check. Older Ori builds cannot connect. The regular **Saved → My Places** file import works without it.

## Connect

1. Keep the `chrome` folder from this directory somewhere stable. In Chrome open `chrome://extensions`, turn on Developer mode and use **Load unpacked** to select that folder. You can pin Ori in Chrome to the toolbar. This build is not published in the Chrome Web Store.
2. In a regular Chrome tab, open your own Ori Home at `http://localhost:<port>/` or `http://127.0.0.1:<port>/`. Check the port and choose **Ori in Chrome → Use this Ori tab**. Only choose an Ori instance you trust.
3. Leave that Home tab open. On a Google Maps tab, click **Ori in Chrome** again. Choose **Bring over my lists** to pick your own Google Takeout file in My Places. Use the English **Saved** export for ordinary lists. Review the selected lists before saving. This makes a local snapshot.
4. On a named Google Maps place, **Save this place** takes the place name and a cleaned Maps link to a draft. Check both, add your note and choose **Save** or **Cancel**. If an earlier draft remains, finish or cancel it in Ori first. Close or Escape sets it aside.
5. Use **Disconnect** in the popup to forget the selected Home. After a server restart or a change of local user, copy any unsaved notes, reload Home and reconnect. Closing or reloading the tab also ends the connection. A missing or stale connection never falls back to another tab.

## Boundaries

Supports HTTPS google.com/maps, www.google.com/maps and maps.google.com. The single-place action needs a named /maps/place/ link. Check the destination, especially if the link contains no place identifier. Searches, generic maps, unexpanded short links and unsupported domains can still be handled manually in Ori. No signed-in Google list is read and no file is chosen for you.

Chrome grants temporary access when you invoke the toolbar action. Only the selected local Ori document receives code to open its normal controls. The popup reads the current tab address to decide which actions to offer. Only a single-place action passes a reconstructed link and name. The extension stores the local origin, tab and document identifiers, and opaque connection and session identifiers in Chrome session memory. The selected Home checks its local server before each transfer. A press expires after five seconds. Once a transfer starts, the Saved dialog keeps checking the server and owner on subsequent saves, even if the popup disconnects. Reload Home to start fresh. It has no background worker, permanent site permissions, cookie access or history permission. It cannot operate in incognito. No other Ori extension is needed.

## Local checks

Run `node --test extensions/places/actions.test.mjs`. For the native toolbar journey, start a fresh isolated `wt demo`. Set `ORI_UI_SANDBOX` and `PLAYWRIGHT_BASE_URL` to its printed sandbox and local URL. Set `ORI_PLACES_CHROME` to a Chrome for Testing executable with the DevTools Extensions.triggerAction command (tested with version 159). Run `npx playwright test tests/my-places-chrome-button.spec.ts --workers=1`. The test loads the unpacked folder into a disposable profile and intercepts the sample Maps pages. It needs no Google login.

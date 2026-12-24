# Installing Ori Agent on macOS

## Quick Start

### Option 1: Download Release (Recommended)

1. On an **Apple Silicon Mac**, download `OriAgent-X.X.X-arm64.dmg` from the
   [latest release](https://github.com/johnjallday/ori-agent/releases/latest).
   To check your Mac, open **Apple menu → About This Mac** and look for an Apple
   chip. Intel Macs do not receive new installers; older Intel DMGs remain in
   the [release history](https://github.com/johnjallday/ori-agent/releases).

2. **Open** the downloaded DMG file

3. **Bypass Gatekeeper Warning** (first time only):

   Since this app is not signed with an Apple Developer certificate, macOS will show a warning:

   > "OriAgent" Not Opened
   > Apple could not verify "OriAgent" is free of malware...

   **To open the app:**
   - **Right-click** (or Control+click) on OriAgent.app
   - Select **"Open"** from the menu
   - Click **"Open"** in the confirmation dialog

   macOS will remember this choice and the app will open normally in the future.

4. **Drag to Applications** folder

5. **Launch** from Applications or Spotlight

### Option 2: Build from Source

If you prefer to build yourself (no Gatekeeper warning):

```bash
# Install prerequisites
brew install go@1.25  # or download from golang.org

# Clone repository
git clone https://github.com/johnjallday/ori-agent.git
cd ori-agent

# Build
make menubar

# Run
./bin/ori-menubar
```

## Alternative Methods to Bypass Gatekeeper

If you downloaded the DMG and see the warning, you can also:

### Method 2: System Settings
1. Try to open OriAgent.app (it will be blocked)
2. Go to **System Settings → Privacy & Security**
3. Scroll down to find "OriAgent was blocked..."
4. Click **"Open Anyway"**
5. Click **"Open"** in the confirmation dialog

### Method 2A: System Settings (with screenshots)
1. Open **System Settings → Privacy & Security** and scroll to the security section.
2. Click **Open Anyway** when you see the block notice:  
   ![Allow from Privacy & Security](images/AddPrivacy.png)
3. Confirm by clicking **Open** in the follow-up dialog:  
   ![Confirm Open](images/Open.png)
4. Relaunch OriAgent (macOS will remember this choice going forward).

### Method 3: Terminal Command
```bash
# Remove quarantine attribute
xattr -d com.apple.quarantine /Applications/OriAgent.app

# Now open normally
open /Applications/OriAgent.app
```

## Setup

After installation:

1. The menu bar icon will appear in the top-right
2. Click the icon to:
   - Start/Stop the server
   - Open the web interface
   - Configure auto-start
3. Visit http://localhost:8765
4. Complete the onboarding wizard

## Calendars on this Mac

Calendar Ops can read the calendars already in the Calendar app (iCloud,
Google, Exchange and any other account added in **System Settings → Internet
Accounts**) on macOS 14 or later. Choose **Calendars on this Mac** in its setup
and press **Allow access**: macOS asks once, in its own dialog, with the
sentence "Ori reads your calendars to show what is coming up." Ori only reads;
it never creates, changes or deletes an event through this connection.

If you pressed **Don't Allow**, macOS does not ask again. Switch Ori on under
**System Settings → Privacy & Security → Calendars** (the setup page has a
button that opens it), then choose **Check again**. That is also where you take
the permission away. To clear it completely:

```bash
tccutil reset Calendar com.ori.ori-agent
```

The reading is done by a small program inside the app,
`OriAgent.app/Contents/Resources/ori-calendar-helper`. When Ori runs from a
terminal (`make run`, `go run ./cmd/server`) macOS holds the terminal
responsible, so the dialog names the terminal instead; build the helper with
`make calendar-helper` for that case.

## Your Mac's Contacts app

The Contacts station in the HQ can find numbers you talk to in Beeper that no
contact holds. Press **Allow access** under its list: macOS asks once, with the
sentence "Ori looks for numbers you talk to that have no contact, and adds one
only when you press Add." Ori reads names, numbers and birthdays. It writes one
number or one new contact for each press on **Add**, and **Undo** takes exactly
that back while it is still as Ori wrote it. It never changes or deletes anything
else, and no assistant or model can reach it.

If you pressed **Don't Allow**, switch Ori on under **System Settings → Privacy &
Security → Contacts** (the station has a button that opens it), then press **Try
again**. To clear the permission completely:

```bash
tccutil reset AddressBook com.ori.ori-agent
```

A small program inside the app does this,
`OriAgent.app/Contents/Resources/ori-contacts-helper`. When Ori runs from a
terminal, the station says that Contacts access needs the Ori app, unless you
build the helper with `make contacts-helper`; the dialog then names the terminal.
A demo, test or branch server never starts it.

## Restart after a reset

Keep the **Reset & Recovery** status tab open. A supported Ori app opened from
Applications or Spotlight can quit and reopen itself after a reviewed reset.
The tab reconnects at the original port before offering **Back to Ori** or
**Continue setup**.

If Ori requests a manual restart (including for the raw binary and the current
launch-at-login mode), choose **Quit** from the Ori menu and reopen the same app.
Choose **Start Server** if it did not start. **Stop Server** followed by
**Start Server** does not quit the app and cannot finish a reset. Reset does not
change the saved menubar port or launch-at-login setting.

## Auto-Start on Login

To have Ori Agent start automatically when you log in:

1. Click the menu bar icon
2. Select **"Start on Login"**
3. The checkmark indicates it's enabled

## Uninstallation

To completely remove Ori Agent:

```bash
# Stop the app
pkill -f ori-menubar

# Remove app
rm -rf /Applications/OriAgent.app

# Remove data (optional)
rm -rf ~/Library/Application\ Support/OriAgent
rm -rf ~/.ori-agent

# Remove auto-start (if enabled)
rm ~/Library/LaunchAgents/com.ori.ori-agent.plist
```

## Troubleshooting

### "App is damaged and can't be opened"

This can happen if the download was corrupted. Try:
```bash
xattr -cr /Applications/OriAgent.app
```

### Menu bar icon doesn't appear

The app may still be loading. Check:
```bash
# See if it's running
ps aux | grep ori-menubar

# Check logs
tail -f ~/Library/Logs/ori-menubar.log
```

### Server won't start

1. Check if port 8765 is already in use:
   ```bash
   lsof -i :8765
   ```

2. View server logs:
   ```bash
   tail -f ~/Library/Logs/ori-menubar.log
   ```

3. Try running the server directly:
   ```bash
   ~/Applications/OriAgent.app/Contents/MacOS/OriAgent
   ```

## Why the Gatekeeper Warning?

macOS shows this warning because:
- The app is not signed with an Apple Developer certificate ($99/year) and is not notarized by Apple
- This is common for free/open-source macOS apps
- The app is safe - you can verify the source code on GitHub

A release signed with Ori's own certificate keeps the permissions you gave
Ori (such as access to a folder) when you install an update over it. That
signature does not come from Apple, so it does not remove this warning: the
first launch still needs the steps above.

**Building from source** avoids this warning entirely, as macOS trusts apps you build yourself.

## Need Help?

- 📖 [Documentation](https://github.com/johnjallday/ori-agent/docs)
- 🐛 [Report an Issue](https://github.com/johnjallday/ori-agent/issues)
- 💬 [Discussions](https://github.com/johnjallday/ori-agent/discussions)

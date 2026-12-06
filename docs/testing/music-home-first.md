# Review a music folder as a Home

Use a disposable Ori server, not a personal workspace. From this branch, run:

```sh
with-keys scripts/music-home-first-demo.sh 18947 /path/to/reaper-plugin /path/to/music-project-management
```

This needs an unused local port, Claude API access for the folder report, Go, the repository’s Node dependencies and Playwright Chromium. The script exports the REAPER `v0.14.0` and Music Project Management `v0.8.0` release fixtures from the supplied Git sources. It runs the journey below against copies of the demo music, then stops the server. Screenshots go to `tasks/evidence-music-home-first/` and the disposable state stays in the printed sandbox. It does not install either package into your own Ori.

To exercise the in-card download, omit the `MUSIC_SOURCE` argument. In that mode the same disposable server starts without Music Project Management. **Review Home setup** shows the reviewed version, source and plugin disclosure. **Not now** leaves the plugin uninstalled; **Download and enable Music Project Management** installs it only in the sandbox, then opens a separate workspace review. This variant needs network access to the reviewed release.

1. **Review or decline.** In the ordinary workspace’s **Ori Music Demo** folder report, choose **Not now**, then **Review Home setup**. The workspace address, folder connection, and manager have not changed. A running or waiting ticket prevents conversion; finish or stop the ticket before reviewing again. An unrelated grant that cannot safely be preserved prevents conversion too.
2. **Convert the workspace.** Review the folder disconnection and required Home hire; choose **Disconnect folder and set up Home**. The same workspace now opens on **Song shelf**. Its note and ticket history are still there. Demo Manager remains on the team and Portfolio Manager is the Home lead. There is no library folder, song workspace, or new song hire. You can leave and return without starting a scan.
3. **List songs.** Use **Review library folders**. Start the library, review adding the discovery folder, then review listing the root and its Albums and Picker Songs scopes. Return to the shelf: **8 songs · 0 song workspaces**; Albums has six, Picker Songs two. A scoped or incomplete listing is identified as partial.
4. **Set up one song.** For Album-1 choose **Set up workspace**, then **Cancel**: zero workspaces. Try again, review its project file and tools, keep placement without staffing, then confirm. Reload: **8 songs · 1 song workspace**. **Open workspace** takes you to Album-1’s linked workspace, not the DAW. Return and choose **Workspaces**: only Album-1 appears. The source files are unchanged.
5. **Try the existing Home.** Report another ordinary workspace’s music folder. Review adding the folder to the existing Home. This does not move the second workspace, change its manager or list any new songs.

Ordinary **A group** remains a separate choice. This journey does not migrate existing Homes or create a workspace per song in bulk.

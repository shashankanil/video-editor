Workprint is a light, neon video player that your AI agents edit in while you watch. In 0.4 they get the tools a real edit needs, and can work from your other computers.

**On a Mac** (Apple silicon, macOS 13 or later): download the `.dmg` and drag Workprint to Applications. It isn't signed by Apple yet, so the first time, go to **System Settings > Privacy & Security** and choose **Open Anyway**.

**On Linux**, as a server for agents and for your Mac to render on. Run the same line to update:

```sh
curl -fsSL https://raw.githubusercontent.com/shashankanil/workprint/main/install.sh | sh -s -- blender cuda
```

## New

- **Speech:** turned into words on your own computer, so agents can cut to what is said and make subtitles. The first time, it downloads 190 MB.
- **Sound:** music and voice-overs, with music that drops while people speak. Agents can measure loudness and find silences.
- **Clips:** speed, volume, zoom, slow push-ins, colour, dissolves and fades. Videos and pictures can go over the film.
- **Many edits in one step,** with one undo.
- **Export:** up to 4K, at the loudness YouTube or podcasts want, with subtitles on the picture or as an `.srt`.
- **Agents on other computers:** turn on **Over Tailscale** or **This network** on the Agents page, then paste the command it shows on the other computer. It's off until you turn it on.
- **Designs** are neon now, with new subtitles. Films that use the built-in designs get the new look too.
- Jumping around in a film no longer lands in the wrong place now and then.

Sessions your agents already had open need a restart to see the new tools.

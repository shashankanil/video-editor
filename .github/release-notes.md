Workprint is a light, neon video player that your AI agents edit in while you watch. In 0.5 they can do everything you can do in the window, and films with music play without freezing.

**On a Mac** (Apple silicon, macOS 13 or later): download the `.dmg` and drag Workprint to Applications. It isn't signed by Apple yet, so the first time, go to **System Settings > Privacy & Security** and choose **Open Anyway**.

**On Linux**, as a server for agents and for your Mac to render on. Run the same line to update:

```sh
curl -fsSL https://raw.githubusercontent.com/shashankanil/workprint/main/install.sh | sh -s -- blender cuda
```

## Fixed

- Films with music, narration, fades or changed speeds could freeze for seconds when you pressed play. If you have 0.4, update.
- **Cancel export** was squashed while a film was exporting.
- Sounds, designs and layers that overlap get a row each, so you can reach all of them.

## New

- **Agents can do everything the window can,** with 12 new tools. They can open a page or point at a clip, copy a film, find a file that moved, cancel a transcription, delete a skill, and set up your agents, computers and network access.
- **Kept safe:** changing agents, linked computers or network access only works from the same computer, and agents are never given the access key.
- **Copy a film** to try another version without touching the first.

Sessions your agents already had open need a restart to see the new tools.

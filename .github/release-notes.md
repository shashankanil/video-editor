Workprint is now its own app: a light, neon video player that your AI agents edit in while you watch.

**On a Mac** (Apple silicon, macOS 13 or later): download the `.dmg` and drag Workprint to Applications. It isn't signed by Apple yet, so the first time, go to **System Settings > Privacy & Security** and choose **Open Anyway**.

**On Linux**, as a server for agents and for your Mac to render on:

```sh
curl -fsSL https://raw.githubusercontent.com/shashankanil/workprint/main/install.sh | sh -s -- blender cuda
```

- **Scenes:** make video in three.js, shaders, Blender or CUDA. Seven ready-made ones to start from, including your footage on a floating 3D screen.
- **Agents connect by themselves:** Workprint adds its tools and guides to the 11 agents it knows, with a switch for each.
- **Other computers:** link one over SSH and heavy scenes render there. Agents on a server can edit, render and export with no window.
- **Films are landscape, 1920 × 1080.** The old vertical and phone formats are gone.

This replaces the earlier version built on T3 Code. The two don't share data.

# Workprint

A desktop workspace where AI agents edit video with you.

> **Unofficial fork.** This project is based on the [T3 Code](https://github.com/pingdotgg/t3code)
> source code. It is not made by, affiliated with, or endorsed by T3 Tools, Inc. Please don't send
> T3 Tools questions or bug reports about it.

## How it works

- **Threads.** Each thread is one editing job done by one agent, on its own cut of your film. Several
  can run at once.
- **Main.** Your main cut changes only when you edit it or bring another cut in, and you can undo that.
- **Changes.** See what an agent did to the film, and accept or reject each change.
- **Script.** Select words to cut them, or to ask for a change.
- **Preview, Timeline, Footage and Compare** open beside the conversation.
- **Locked shots** are refused by the editing tools until you unlock them.

Video rendering uses [HyperFrames](https://www.npmjs.com/package/hyperframes).

## Download

**[Download Workprint for Mac](https://github.com/shashankanil/workprint/releases)** (early test
version). It needs Apple silicon, macOS 13 or later, and a coding agent such as Claude Code or Codex
already installed and signed in.

macOS blocks it the first time, because it isn't signed with a paid Apple developer account. Go to
System Settings > Privacy & Security and click **Open Anyway**.

## Status

Early and under development. There is no speech-to-text yet, so cutting by words in the Script panel
doesn't work on your own footage. The documentation and a few messages still mention T3 Code.

## Documentation

[docs/editor.md](./docs/editor.md) covers what this fork adds, every T3 Code file it changes, how to
merge new T3 Code versions, and what still needs checking on a Mac.

The code that connects to agents is kept identical to T3 Code:

```sh
node scripts/check-agent-code.mjs
```

The other pages in `docs/` come from T3 Code and describe the original project.

## Licence

The source code is under the [MIT License](./LICENSE), with T3 Tools' copyright notice kept. T3 Code's
name and logos belong to T3 Tools, Inc.; see [TRADEMARK.md](./TRADEMARK.md).

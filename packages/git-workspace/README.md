# `@sortedyuan/git-workspace`

Git workspace management, round checkpoints, structured diffs, managed worktrees, and optimistic file restoration for May applications.

```ts
import { ProjectGitWorkspace } from "@sortedyuan/git-workspace";

const workspace = await ProjectGitWorkspace.open({
  workspaceRoot: process.cwd(),
  dataRoot: "./.may/git-workspace",
});

const status = await workspace.status();
const diff = await workspace.diff({ scope: "workspace" });
```

## Capabilities

- **Repository identity and safety**: verifies Git repository roots, guards against symlink escapes, and isolates shadow snapshots from user staging state.
- **Round checkpoints and recovery**: saves bounded checkpoints with crash-intent journals so interrupted commits recover without duplicating history.
- **Managed worktrees**: creates, lists, and safely removes managed worktrees while protecting unmerged work.
- **Structured diffs and restoration**: produces structured text/binary diff entries and optimistic-locked restore previews.

## Requirements and Verification

Node.js `>=22.16.0` and `git` are required. Public entry point: `@sortedyuan/git-workspace`. Runtime dependencies: `@sortedyuan/may`, `diff`, and `simple-git`.

See the [repository development guide](../../docs/en/guides/repository-development.md) ([简体中文](../../docs/zh-CN/guides/repository-development.md)) for verification commands.

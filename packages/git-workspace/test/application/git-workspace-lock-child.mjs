import { ProjectGitWorkspace } from "@sortedyuan/git-workspace";

const workspace = await ProjectGitWorkspace.open(JSON.parse(process.argv[2]));
await workspace.beginRound({ sessionId: "child-process" });
process.send({ ready: true });
setInterval(() => {}, 1000);

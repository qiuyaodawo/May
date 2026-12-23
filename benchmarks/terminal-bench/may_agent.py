"""Harbor's ACP runner with the locally packed Linux build."""
import os
from pathlib import Path

from harbor.agents.installed.acp import AcpAgent


class MaybeCode(AcpAgent):
    async def install(self, environment):
        for source, target in [
            (Path(os.environ["MAY_TB_RUNTIME"]), "runtime.tar"),
            (Path(os.environ["MAY_TB_RUNNER"]), "runner.tar"),
            (Path(__file__).with_name("usage.py"), "usage.py"),
        ]:
            await environment.upload_file(source_path=source, target_path="/installed-agent/" + target)
        await self.exec_as_root(environment, command=r"""set -eu
mkdir -p /opt/may/python /opt/harbor-acp-venv/bin
tar -xf /installed-agent/runtime.tar -C /opt/may
tar -xf /installed-agent/runner.tar -C /opt/may/python
chmod +x /opt/may/bin/node
cat > /opt/harbor-acp-venv/bin/python <<'SCRIPT'
#!/bin/sh
trap '/usr/local/bin/python /installed-agent/usage.py' EXIT
PYTHONPATH=/opt/may/python /usr/local/bin/python "$@"
SCRIPT
chmod +x /opt/harbor-acp-venv/bin/python
PYTHONPATH=/opt/may/python python -c 'from acp import text_block, PROTOCOL_VERSION'
/opt/may/bin/node --version
""")

    async def configure(self, environment):
        await super().configure(environment)
        await self._upload_config_text(
            environment,
            content=os.environ["MAY_TB_CONNECTION"],
            remote_path="/opt/may/config.json",
            filename="connection.json",
        )

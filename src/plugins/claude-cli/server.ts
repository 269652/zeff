import { mcpHostsPoint } from "@/plugins/work/mcp-point";
import { CLAUDE_MCP_HOST } from "./mcp";

/** What the Claude CLI registers for other plugins (loaded through plugins/contributions): its MCP servers, for Work's MCP popover. */
mcpHostsPoint.contribute("claude-cli", CLAUDE_MCP_HOST);

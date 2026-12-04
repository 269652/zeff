import { mcpHostsPoint } from "@/plugins/work/mcp-point";
import { COPILOT_MCP_HOST } from "./mcp";

/** What the Copilot CLI registers for other plugins (loaded through plugins/contributions): its MCP servers, for Work's MCP popover. */
mcpHostsPoint.contribute("copilot-cli", COPILOT_MCP_HOST);

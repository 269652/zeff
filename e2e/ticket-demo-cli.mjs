// A stand-in for the Claude CLI in the ticket demo (ticket-demo.mjs): `mcp list` says the demo's tool is connected.
if (process.argv[2] === "mcp" && process.argv[3] === "list") console.log("figma: https://mcp.figma.com/mcp (HTTP) - ✔ Connected");
else process.exit(1);

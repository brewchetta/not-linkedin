// GET /.well-known/oauth-protected-resource/api/mcp: the same metadata as the root form, at the path-suffixed
// address the MCP spec and Claude look for first (RFC 9728 section 3.1, for a resource at /api/mcp).
export { GET, OPTIONS } from "../../route";

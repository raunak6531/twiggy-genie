import { McpServer } from '@modelcontextprotocol/server';
import type { AuthenticatedUser } from '../services/authService.js';
import { registerTwiggyTools } from './tools.js';

/**
 * Creates a fresh isolated McpServer instance scoped exclusively to one verified user.
 * No global mutable user state is ever stored.
 */
export function createMcpServerForUser(user: AuthenticatedUser): McpServer {
  const server = new McpServer({
    name: 'twiggy-genie-mcp',
    version: '1.0.0',
  });

  registerTwiggyTools(server, user);
  return server;
}

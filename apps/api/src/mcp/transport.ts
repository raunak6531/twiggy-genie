import { requireBearerAuth } from '@modelcontextprotocol/express';
import { NodeStreamableHTTPServerTransport } from '@modelcontextprotocol/node';
import { OAuthError, OAuthErrorCode } from '@modelcontextprotocol/server';
import { Router, type Request, type Response } from 'express';
import { AppError } from '../errors.js';
import { type AuthenticatedUser, verifyAuthTokenWithExpiry } from '../services/authService.js';
import { createMcpServerForUser } from './server.js';

/**
 * Verifies Authorization: Bearer <JWT> strictly using the existing authService.
 * Attaches the verified user to req.auth.extra.user — zero global mutable state.
 */
const mcpBearerAuth = requireBearerAuth({
  verifier: {
    async verifyAccessToken(token: string) {
      try {
        const { user, expiresAt } = await verifyAuthTokenWithExpiry(token);
        if (!expiresAt) {
          throw new OAuthError(OAuthErrorCode.InvalidToken, 'Token is missing expiration claim.');
        }
        return {
          token,
          clientId: user.id,
          scopes: ['mcp'],
          expiresAt,
          extra: { user },
        };
      } catch (err) {
        if (err instanceof OAuthError) throw err;
        if (err instanceof AppError && err.code === 'UNAUTHORIZED') {
          throw new OAuthError(OAuthErrorCode.InvalidToken, 'Invalid or expired bearer token.');
        }
        throw new OAuthError(
          OAuthErrorCode.ServerError,
          'Authentication service temporarily unavailable.',
        );
      }
    },
  },
});

function getVerifiedUser(req: Request): AuthenticatedUser | null {
  const extra = (req as Request & { auth?: { extra?: { user?: AuthenticatedUser } } }).auth?.extra;
  return extra?.user ?? null;
}

function respondMethodNotAllowed(_req: Request, res: Response): void {
  res
    .status(405)
    .set('Allow', 'POST')
    .json({
      jsonrpc: '2.0',
      error: {
        code: -32000,
        message: 'Method not allowed in stateless Streamable HTTP MCP mode. Use POST /mcp.',
      },
      id: null,
    });
}

/**
 * Mounts the remote Streamable HTTP MCP endpoint at /mcp.
 *
 * Security model:
 * - Stateless per-request transport (`sessionIdGenerator: undefined`).
 * - Every HTTP request MUST carry a valid `Authorization: Bearer <JWT>` header.
 * - Each request gets its own isolated McpServer + Transport bound to that single user.
 * - Guarantees zero cross-user context leakage under concurrent requests.
 */
export function createMcpRouter(): Router {
  const router = Router();

  router.post('/mcp', mcpBearerAuth, async (req, res) => {
    const user = getVerifiedUser(req);
    if (!user) {
      res.status(401).json({
        jsonrpc: '2.0',
        error: { code: -32001, message: 'Authentication required.' },
        id: null,
      });
      return;
    }

    const server = createMcpServerForUser(user);
    const transport = new NodeStreamableHTTPServerTransport({
      sessionIdGenerator: undefined,
    });

    res.on('close', () => {
      void transport.close().catch(() => undefined);
      void server.close().catch(() => undefined);
    });

    try {
      await server.connect(transport);
      await transport.handleRequest(req, res, req.body);
    } catch (error) {
      console.error('MCP transport error:', error instanceof Error ? error.message : 'Unknown');
      if (!res.headersSent) {
        res.status(500).json({
          jsonrpc: '2.0',
          error: { code: -32603, message: 'Internal MCP server error.' },
          id: null,
        });
      }
    }
  });

  // Require valid Bearer authentication on GET /mcp and DELETE /mcp as well,
  // then return 405 Method Not Allowed per stateless Streamable HTTP specification.
  router.get('/mcp', mcpBearerAuth, respondMethodNotAllowed);
  router.delete('/mcp', mcpBearerAuth, respondMethodNotAllowed);

  return router;
}

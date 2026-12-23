import { createMcpExpressApp } from '@modelcontextprotocol/express';
import cookieParser from 'cookie-parser';
import cors from 'cors';
import type { Express } from 'express';
import helmet from 'helmet';
import { MCP_TOOL_NAMES } from '@twiggy/shared';
import { env } from './config/env.js';
import { checkDatabaseHealth } from './db/pool.js';
import { createMcpRouter } from './mcp/transport.js';
import { errorHandler } from './middleware/errorHandler.js';
import { createAuthRouter } from './routes/authRoutes.js';
import { createCartRouter } from './routes/cartRoutes.js';
import { createCatalogRouter } from './routes/catalogRoutes.js';
import { createChatRouter } from './routes/chatRoutes.js';
import { createEvalRouter } from './routes/evalRoutes.js';
import { createOrderRouter } from './routes/orderRoutes.js';

export function createApp(): Express {
  // Uses @modelcontextprotocol/express v2 helper with localhost DNS-rebinding & Origin guards in dev.
  const app = createMcpExpressApp({
    host: env.NODE_ENV === 'production' ? '0.0.0.0' : '127.0.0.1',
    jsonLimit: '1mb',
  });

  // Trust Render's reverse proxy so HTTPS protocol/cookie flags & client IP work accurately.
  app.set('trust proxy', 1);

  app.use(helmet());
  app.use(
    cors({
      origin: env.CORS_ORIGIN.split(',').map((origin) => origin.trim()),
      credentials: true,
      allowedHeaders: [
        'Content-Type',
        'Authorization',
        'Accept',
        'Mcp-Session-Id',
        'MCP-Protocol-Version',
      ],
      exposedHeaders: ['Mcp-Session-Id'],
    }),
  );
  app.use(cookieParser());

  app.get('/health', async (_req, res) => {
    const database = await checkDatabaseHealth();
    const isDegraded = database.status === 'error';

    res.status(isDegraded ? 503 : 200).json({
      status: isDegraded ? 'degraded' : 'ok',
      service: 'twiggy-genie-api',
      timestamp: new Date().toISOString(),
      environment: env.NODE_ENV,
      database,
      mcpToolsConfigured: MCP_TOOL_NAMES.length,
    });
  });

  // Remote Streamable HTTP MCP endpoint (/mcp)
  app.use(createMcpRouter());

  // REST API endpoints (/api/*)
  app.use('/api', createEvalRouter());
  app.use('/api', createAuthRouter());
  app.use('/api', createCatalogRouter());
  app.use('/api', createCartRouter());
  app.use('/api', createOrderRouter());
  app.use('/api', createChatRouter());

  // 404 fallback for unknown API paths
  app.use('/api', (_req, res) => {
    res.status(404).json({
      error: {
        code: 'NOT_FOUND',
        message: 'API endpoint not found.',
      },
    });
  });

  app.use(errorHandler);

  return app;
}

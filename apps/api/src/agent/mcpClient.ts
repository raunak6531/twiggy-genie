import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { MCP_TOOL_NAMES, type McpToolName } from '@twiggy/shared';
import { env } from '../config/env.js';

export interface GeminiFunctionDeclaration {
  type: 'function';
  name: string;
  description: string;
  parameters: Record<string, unknown>;
}

export interface McpToolCallResult {
  isError: boolean;
  data: Record<string, unknown>;
  rawText: string;
}

export interface GenieMcpConnection {
  tools: GeminiFunctionDeclaration[];
  allowedToolNames: ReadonlySet<string>;
  callTool: (name: string, args: Record<string, unknown>) => Promise<McpToolCallResult>;
  close: () => Promise<void>;
}

const ALLOWED_TOOL_SET: ReadonlySet<string> = new Set<string>(MCP_TOOL_NAMES);

/**
 * Strips JSON Schema keywords that Gemini's OpenAPI-subset validator ignores or rejects,
 * preserving type, properties, required, enum, items, description, minimum, maximum.
 */
function sanitizeJsonSchemaForGemini(schema: unknown): Record<string, unknown> {
  if (!schema || typeof schema !== 'object' || Array.isArray(schema)) {
    return { type: 'object', properties: {} };
  }

  const input = schema as Record<string, unknown>;
  const output: Record<string, unknown> = {};

  for (const [key, value] of Object.entries(input)) {
    if (
      key === '$schema' ||
      key === '$id' ||
      key === 'additionalProperties' ||
      key === 'minLength' ||
      key === 'maxLength' ||
      key === 'pattern' ||
      key === 'default' ||
      key === 'format'
    ) {
      continue;
    }

    if (key === 'properties' && value && typeof value === 'object' && !Array.isArray(value)) {
      const cleanProps: Record<string, unknown> = {};
      for (const [propKey, propVal] of Object.entries(value as Record<string, unknown>)) {
        cleanProps[propKey] = sanitizeJsonSchemaForGemini(propVal);
      }
      output.properties = cleanProps;
      continue;
    }

    if (key === 'items') {
      output.items = sanitizeJsonSchemaForGemini(value);
      continue;
    }

    output[key] = value;
  }

  if (!output.type && output.properties) {
    output.type = 'object';
  }
  return output;
}

export function convertMcpToolsToGeminiDeclarations(
  mcpTools: Array<{ name: string; description?: string; inputSchema?: unknown }>,
): GeminiFunctionDeclaration[] {
  const declarations: GeminiFunctionDeclaration[] = [];

  for (const tool of mcpTools) {
    // Hard allow-list: only the exact eight approved MCP tool names may be exposed to Gemini.
    if (!ALLOWED_TOOL_SET.has(tool.name)) {
      continue;
    }
    declarations.push({
      type: 'function',
      name: tool.name,
      description: tool.description ?? `MCP tool ${tool.name}`,
      parameters: sanitizeJsonSchemaForGemini(tool.inputSchema),
    });
  }

  return declarations;
}

const MAX_CONNECT_ATTEMPTS = 3;

function isTransientConnectError(err: unknown): boolean {
  const message = err instanceof Error ? err.message : String(err ?? '');
  return /ECONNREFUSED|ECONNRESET|ETIMEDOUT|fetch failed|network|timeout|502|503|504|temporarily unavailable/i.test(
    message,
  );
}

/**
 * Connects Genie to the real Streamable HTTP /mcp endpoint using the user's verified Bearer JWT.
 * Never bypasses /mcp by importing internal domain services.
 *
 * Safe retry policy: ONLY connection init & listTools() retry on transient failures (cold starts / blips).
 * Tool calls (`callTool`) are NEVER blindly retried so mutations cannot replay accidentally.
 */
export async function connectGenieMcpClient(
  bearerToken: string,
  mcpUrl: string = env.MCP_SERVER_URL,
): Promise<GenieMcpConnection> {
  let client: Client | null = null;
  let listed: Awaited<ReturnType<Client['listTools']>> | null = null;
  let lastErr: unknown;

  for (let attempt = 1; attempt <= MAX_CONNECT_ATTEMPTS; attempt++) {
    const candidate = new Client({
      name: 'twiggy-genie-agent',
      version: '1.0.0',
    });
    const transport = new StreamableHTTPClientTransport(new URL(mcpUrl), {
      requestInit: {
        headers: {
          Authorization: `Bearer ${bearerToken}`,
        },
      },
    });

    try {
      await candidate.connect(transport);
      listed = await candidate.listTools();
      client = candidate;
      break;
    } catch (err) {
      lastErr = err;
      await candidate.close().catch(() => undefined);
      if (!isTransientConnectError(err) || attempt === MAX_CONNECT_ATTEMPTS) {
        throw err;
      }
      await new Promise((resolve) => setTimeout(resolve, 500 * attempt));
    }
  }

  if (!client || !listed) {
    throw lastErr ?? new Error('Unable to connect to MCP server.');
  }

  try {
    const tools = convertMcpToolsToGeminiDeclarations(listed.tools);

    return {
      tools,
      allowedToolNames: ALLOWED_TOOL_SET,
      async callTool(name: string, args: Record<string, unknown>): Promise<McpToolCallResult> {
        if (!ALLOWED_TOOL_SET.has(name)) {
          return {
            isError: true,
            data: {
              error: {
                code: 'FORBIDDEN',
                message: `Tool "${name}" is not in the approved eight-tool MCP allow-list.`,
              },
            },
            rawText: JSON.stringify({
              error: {
                code: 'FORBIDDEN',
                message: `Tool "${name}" is not allowed.`,
              },
            }),
          };
        }

        const raw = await client.callTool({
          name: name as McpToolName,
          arguments: args,
        });
        const content = (
          raw as { content?: Array<{ type: string; text?: string }>; isError?: boolean }
        ).content;
        const rawText = content?.[0]?.text ?? '{}';
        let data: Record<string, unknown>;
        try {
          data = JSON.parse(rawText) as Record<string, unknown>;
        } catch {
          data = { text: rawText };
        }
        return {
          isError: Boolean((raw as { isError?: boolean }).isError),
          data,
          rawText,
        };
      },
      async close() {
        await client.close();
      },
    };
  } catch (err) {
    await client.close().catch(() => undefined);
    throw err;
  }
}
